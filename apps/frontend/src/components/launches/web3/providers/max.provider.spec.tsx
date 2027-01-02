// @vitest-environment jsdom
import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import copy from 'copy-to-clipboard';
import { MaxProvider } from './max.provider';

const mocks = vi.hoisted(() => ({ fetcher: vi.fn(), show: vi.fn() }));

vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => mocks.fetcher,
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({ maxBotName: '@vezdepost_bot' }),
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@gitroom/react/toaster/toaster', () => ({
  useToaster: () => ({ show: mocks.show }),
}));
vi.mock('@gitroom/react/form/button', () => ({
  Button: ({
    children,
    onClick,
    disabled,
    type,
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type={type} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock('copy-to-clipboard', () => ({ default: vi.fn(() => true) }));

const response = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  json: vi.fn().mockResolvedValue(body),
});
const MINUTE = 60_000;
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const openChannel = (onComplete = vi.fn()) => {
  const view = render(
    <MaxProvider onComplete={onComplete} nonce="nonce_123" />
  );
  fireEvent.click(screen.getByRole('button', { name: /channel/i }));
  return { ...view, onComplete };
};
const returnToWindow = (state: 'visible' | 'hidden' = 'visible') => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  fireEvent(document, new Event('visibilitychange'));
};

describe('MaxProvider connection guide', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetcher.mockImplementation(
      () => new Promise<Response>(() => undefined)
    );
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('starts with group and channel choices', () => {
    render(<MaxProvider onComplete={vi.fn()} nonce="nonce_123" />);
    expect(screen.getByRole('button', { name: /group/i })).not.toBeNull();
    expect(screen.getByRole('button', { name: /channel/i })).not.toBeNull();
    expect(mocks.fetcher).not.toHaveBeenCalled();
  });

  it('shows the bot, permissions, and command and starts checking', () => {
    render(<MaxProvider onComplete={vi.fn()} nonce="nonce_123" />);
    fireEvent.click(screen.getByRole('button', { name: /group/i }));
    expect(
      screen
        .getByRole('link', { name: /open the vezdepost bot/i })
        .getAttribute('href')
    ).toBe('https://max.ru/vezdepost_bot');
    expect(
      screen.getByText(/read all messages and write messages/i)
    ).not.toBeNull();
    expect(screen.getAllByText('/connect nonce_123').length).toBeGreaterThan(0);
    expect(mocks.fetcher).toHaveBeenCalledTimes(1);
    expect(mocks.fetcher).toHaveBeenCalledWith(
      '/integrations/max/updates?word=nonce_123'
    );
    expect(
      screen.getByText(/the bot does not reply in the group/i)
    ).not.toBeNull();
    expect(screen.queryByRole('button', { name: /check/i })).toBeNull();
  });

  it('copies the exact command', () => {
    render(<MaxProvider onComplete={vi.fn()} nonce="nonce_123" />);
    fireEvent.click(screen.getByRole('button', { name: /channel/i }));
    fireEvent.click(screen.getByRole('button', { name: /copy command/i }));
    expect(copy).toHaveBeenCalledWith('/connect nonce_123');
  });

  it('completes a verified connection without a button', async () => {
    mocks.fetcher.mockResolvedValueOnce(
      response({ status: 'ready', chatId: 321 })
    );
    const { onComplete } = openChannel();
    await waitFor(() =>
      expect(onComplete).toHaveBeenCalledWith('321', 'nonce_123')
    );
  });

  it.each([
    ['bot_not_admin', /not an administrator yet/i],
    ['missing_permissions', /does not have enough permissions/i],
  ])('explains %s and connects once it is fixed', async (status, text) => {
    vi.useFakeTimers();
    mocks.fetcher.mockResolvedValue(response({ status, candidateChatId: 321 }));
    const { onComplete } = openChannel();
    await advance(5_000);
    expect(screen.getByText(text)).not.toBeNull();

    mocks.fetcher.mockResolvedValue(response({ status: 'ready', chatId: 321 }));
    await advance(5_000);
    expect(onComplete).toHaveBeenCalledWith('321', 'nonce_123');
  });

  it('explains that the command went to the bot and keeps checking', async () => {
    vi.useFakeTimers();
    mocks.fetcher.mockResolvedValue(
      response({ status: 'waiting', sentToDialog: true })
    );
    const { onComplete } = openChannel();
    await advance(5_000);
    expect(screen.getByText(/sent the command to the bot/i)).not.toBeNull();

    mocks.fetcher.mockResolvedValue(response({ status: 'ready', chatId: 321 }));
    await advance(5_000);
    expect(onComplete).toHaveBeenCalledWith('321', 'nonce_123');
  });

  it.each([
    [
      'a lost connection',
      () => mocks.fetcher.mockRejectedValue(new Error('network')),
      /vezdepost is not responding/i,
    ],
    [
      'a restarting server',
      () =>
        mocks.fetcher.mockResolvedValue({
          ok: false,
          status: 502,
          json: vi.fn().mockRejectedValue(new SyntaxError('<html>')),
        }),
      /vezdepost is not responding/i,
    ],
    [
      'an error of MAX',
      () => mocks.fetcher.mockResolvedValue(response({ status: 'max_error' })),
      /MAX is not responding/i,
    ],
    [
      'a request that never ends',
      () => mocks.fetcher.mockReturnValue(new Promise(() => undefined)),
      /vezdepost is not responding/i,
    ],
  ])('keeps checking after %s', async (_name, fail, text) => {
    vi.useFakeTimers();
    fail();
    const { onComplete } = openChannel();
    await advance(2 * MINUTE);
    expect(screen.getByText(text)).not.toBeNull();

    mocks.fetcher.mockResolvedValue(response({ status: 'waiting' }));
    await advance(35_000);
    expect(screen.queryByText(text)).toBeNull();

    mocks.fetcher.mockResolvedValue(response({ status: 'ready', chatId: 321 }));
    await advance(5_000);
    expect(onComplete).toHaveBeenCalledWith('321', 'nonce_123');
  });

  it('stops and asks to start over when the code has expired', async () => {
    vi.useFakeTimers();
    mocks.fetcher.mockResolvedValue(response({ statusCode: 403 }, 403));
    openChannel();
    await advance(MINUTE);
    expect(screen.getByText(/the code has expired/i)).not.toBeNull();
    expect(screen.queryByRole('button', { name: /check again/i })).toBeNull();
    returnToWindow();
    await advance(MINUTE);
    expect(mocks.fetcher).toHaveBeenCalledTimes(1);
  });

  it('ignores a response after unmount', async () => {
    let resolveRequest!: (value: ReturnType<typeof response>) => void;
    mocks.fetcher.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRequest = resolve;
      })
    );
    const { unmount, onComplete } = openChannel();
    unmount();
    await act(async () => {
      resolveRequest(response({ status: 'ready', chatId: 321 }));
      await Promise.resolve();
    });
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('stops checking after Back', async () => {
    vi.useFakeTimers();
    mocks.fetcher.mockResolvedValue(response({ status: 'waiting' }));
    openChannel();
    await advance(5_000);
    fireEvent.click(screen.getByRole('button', { name: /back/i }));
    mocks.fetcher.mockClear();
    returnToWindow();
    await advance(MINUTE);
    expect(mocks.fetcher).not.toHaveBeenCalled();
  });

  it('checks for fifteen minutes, then says what to look at and offers retry', async () => {
    vi.useFakeTimers();
    mocks.fetcher.mockResolvedValue(response({ status: 'waiting' }));
    openChannel();
    await advance(14 * MINUTE);
    expect(screen.queryByRole('button', { name: /check again/i })).toBeNull();
    await advance(2 * MINUTE);
    expect(
      screen.getByText(/have not found the command in MAX/i)
    ).not.toBeNull();

    mocks.fetcher.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /check again/i }));
    expect(mocks.fetcher).toHaveBeenCalledTimes(1);
  });

  it('resumes a finished check when the person comes back from MAX', async () => {
    vi.useFakeTimers();
    mocks.fetcher.mockResolvedValue(response({ status: 'waiting' }));
    openChannel();
    await advance(16 * MINUTE);
    mocks.fetcher.mockClear();

    returnToWindow('hidden');
    expect(mocks.fetcher).not.toHaveBeenCalled();
    returnToWindow();
    expect(mocks.fetcher).toHaveBeenCalledTimes(1);
  });

  it('replaces a request that hung while the page was suspended', async () => {
    mocks.fetcher.mockReturnValueOnce(new Promise(() => undefined));
    const { onComplete } = openChannel();
    mocks.fetcher.mockResolvedValue(response({ status: 'ready', chatId: 321 }));
    returnToWindow();
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
  });
});
