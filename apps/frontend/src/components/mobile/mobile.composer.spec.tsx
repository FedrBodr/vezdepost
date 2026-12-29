// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
const uploader = vi.hoisted(() => ({ upload: vi.fn(), resume: vi.fn() }));
const search = vi.hoisted(() => ({ params: new URLSearchParams() }));
const list = vi.hoisted(() => ({
  isLoading: false,
  data: [
    ['vk-1', 'Мой VK', 'vk'],
    ['tg-1', 'Канал', 'telegram'],
  ].map(([id, name, identifier]) => ({
    id,
    name,
    identifier,
    picture: '/p.jpg',
    disabled: false,
    refreshNeeded: false,
    inBetweenSteps: false,
  })),
}));

vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock(
  '@gitroom/frontend/components/launches/helpers/use.integration.list',
  () => ({ useIntegrationList: () => list })
);
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetchMock,
}));
vi.mock('@gitroom/frontend/components/mobile/use.mobile.upload', () => ({
  useMobileUpload: () => uploader,
}));
vi.mock('@gitroom/frontend/components/mobile/use.mobile.goal', () => ({
  useMobileGoal: () => vi.fn(),
}));
// The rich editor has its own spec; a textarea reports what it would.
vi.mock('@gitroom/frontend/components/mobile/mobile.editor', () => ({
  MobileEditor: ({ html, onChange }: any) => (
    <textarea
      data-html={html}
      value={html.replace(/<[^>]+>/g, '')}
      onChange={(event) =>
        onChange({
          html: event.target.value ? `<p>${event.target.value}</p>` : '',
          text: event.target.value,
        })
      }
    />
  ),
  textToEditorHtml: (text: string) => (text ? `<p>${text}</p>` : ''),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => search.params,
}));

import { MobileComposerProvider } from './mobile.composer';
import { MobilePostScreen } from './mobile.post.screen';

// Another tab of /m unmounts the screen; the provider lives in the layout.
const App = ({ tab = 'post' }: { tab?: string }) => (
  <MobileComposerProvider>
    {tab === 'post' ? <MobilePostScreen /> : <div>Другая вкладка</div>}
  </MobileComposerProvider>
);
const openApp = () => {
  const view = render(<App />);
  return { ...view, go: (tab: string) => view.rerender(<App tab={tab} />) };
};

const response = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body }) as Response;
const deferred = <T,>() => {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};
const textbox = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const type = (value: string) =>
  fireEvent.change(textbox(), { target: { value } });
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
const pick = (...names: string[]) =>
  fireEvent.change(screen.getByLabelText('Добавить фото или видео'), {
    target: {
      files: names.map((name) => new File(['x'], name)),
    },
  });
const pressed = (name: string) =>
  screen.getByRole('button', { name }).getAttribute('aria-pressed');
const image = (path: string) => document.querySelector(`img[src="${path}"]`);
const quickPosts = () =>
  fetchMock.mock.calls.filter(([url]) => url === '/posts/quick');

beforeEach(() => {
  cleanup();
  localStorage.clear();
  fetchMock.mockReset();
  uploader.upload.mockReset();
  uploader.resume.mockReset();
  search.params = new URLSearchParams();
  window.history.replaceState(null, '', '/m');
});

describe('the post while another tab of /m is open', () => {
  it('keeps text, media and date while another tab is open', async () => {
    uploader.upload.mockResolvedValueOnce({ id: 'm1', path: '/a.jpg' });
    const { go } = openApp();
    type('Привет');
    pick('a.jpg');
    await waitFor(() => expect(image('/a.jpg')).toBeTruthy());
    press('Дата');
    const date = () => screen.getByLabelText('Дата') as HTMLInputElement;
    fireEvent.change(date(), { target: { value: '2099-01-02T10:30' } });
    go('queue');
    go('post');
    expect(textbox().value).toBe('Привет');
    expect(image('/a.jpg')).toBeTruthy();
    expect(date().value).toBe('2099-01-02T10:30');
  });

  it('keeps uploading while another tab is open', async () => {
    const file = deferred<{ id: string; path: string }>();
    uploader.upload.mockReturnValueOnce(file.promise);
    const { go } = openApp();
    pick('a.jpg');
    await waitFor(() => expect(uploader.upload).toHaveBeenCalledTimes(1));
    go('queue');
    expect(uploader.upload.mock.calls[0][1].signal.aborted).toBe(false);
    await act(async () => file.resolve({ id: 'm1', path: '/a.jpg' }));
    go('post');
    expect(image('/a.jpg')).toBeTruthy();
  });

  it('handles the send response while another tab is open', async () => {
    const first = deferred<Response>();
    fetchMock.mockReturnValueOnce(first.promise);
    const { go } = openApp();
    type('Привет');
    press('Мой VK');
    press('Канал');
    press('Опубликовать');
    go('queue');
    await act(async () =>
      first.resolve(
        response({
          published: [{ id: 'vk-1', name: 'Мой VK' }],
          failed: [{ id: 'tg-1', name: 'Канал', error: 'нет прав' }],
        })
      )
    );
    expect(JSON.parse(localStorage.getItem('vz-mobile-channels')!)).toEqual([
      'tg-1',
    ]);
    go('post');
    expect(textbox().value).toBe('Привет');
    expect(pressed('Мой VK')).toBe('false');
    expect(pressed('Канал')).toBe('true');

    const second = deferred<Response>();
    fetchMock.mockReturnValueOnce(second.promise);
    press('Опубликовать');
    go('queue');
    await act(async () =>
      second.resolve(
        response({ published: [{ id: 'tg-1', name: 'Канал' }], failed: [] })
      )
    );
    go('post');
    expect(textbox().value).toBe('');
    expect(screen.getByText('✅ Ушло: Канал')).toBeTruthy();
  });

  it('sends once', () => {
    fetchMock.mockReturnValue(new Promise(() => undefined));
    openApp();
    type('Привет');
    press('Мой VK');
    const publish = screen.getByRole('button', { name: 'Опубликовать' });
    // Both taps land before React has re-rendered the disabled button.
    act(() => {
      publish.click();
      publish.click();
    });
    expect(quickPosts()).toHaveLength(1);
  });

  it('removing a ready file never calls the server', async () => {
    uploader.upload.mockResolvedValueOnce({ id: 'm1', path: '/a.jpg' });
    openApp();
    pick('a.jpg');
    await waitFor(() => expect(image('/a.jpg')).toBeTruthy());
    press('Убрать');
    expect(image('/a.jpg')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
