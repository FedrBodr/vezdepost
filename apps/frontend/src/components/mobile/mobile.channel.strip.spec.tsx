// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock(
  '@gitroom/react/translation/get.transation.service.client',
  async () => {
    const { default: ru } = await import(
      '@gitroom/react/translation/locales/ru/translation.json'
    );
    const t = (key: string, fallback: string) =>
      (ru as Record<string, string>)[key] || fallback;
    return { useT: () => t };
  }
);

import { MobileChannelStrip } from './mobile.channel.strip';

const channels = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `c${index + 1}`,
    name: `Канал ${index + 1}`,
    identifier: 'vk',
    picture: '/p.jpg',
    disabled: false,
    refreshNeeded: false,
    inBetweenSteps: false,
  }));
const names = () =>
  screen.getAllByRole('button').map(({ textContent }) => textContent);

beforeEach(cleanup);

describe('MobileChannelStrip', () => {
  it('shows six channels without a "more" button', () => {
    render(
      <MobileChannelStrip
        channels={channels(6)}
        selected={[]}
        onToggle={vi.fn()}
      />
    );
    expect(names()).toHaveLength(6);
    expect(screen.queryByText(/Ещё/)).toBeNull();
  });

  it('folds the rest under "Ещё N" and opens it on a tap', () => {
    render(
      <MobileChannelStrip
        channels={channels(8)}
        selected={[]}
        onToggle={vi.fn()}
      />
    );
    expect(names()).toHaveLength(7);
    fireEvent.click(screen.getByRole('button', { name: 'Ещё 2' }));
    expect(names()).toHaveLength(8);
    expect(names()).toContain('Канал 8');
    expect(screen.queryByText(/Ещё/)).toBeNull();
  });

  it('never hides a selected channel', () => {
    render(
      <MobileChannelStrip
        channels={channels(8)}
        selected={['c8']}
        onToggle={vi.fn()}
      />
    );
    expect(
      screen
        .getByRole('button', { name: 'Канал 8' })
        .getAttribute('aria-pressed')
    ).toBe('true');
    expect(screen.getByRole('button', { name: 'Ещё 1' })).toBeTruthy();
  });

  it('wraps instead of scrolling sideways', () => {
    render(
      <MobileChannelStrip
        channels={channels(3)}
        selected={[]}
        onToggle={vi.fn()}
      />
    );
    const strip = screen.getByTestId('channel-strip');
    expect(strip.className).toContain('flex-wrap');
    expect(strip.className).not.toContain('overflow-x');
  });

  it('toggles an active channel and keeps a broken one off', () => {
    const onToggle = vi.fn();
    const [first, second] = channels(2);
    render(
      <MobileChannelStrip
        channels={[first, { ...second, refreshNeeded: true }]}
        selected={[]}
        onToggle={onToggle}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Канал 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Канал 2' }));
    expect(onToggle.mock.calls).toEqual([['c1']]);
  });
});
