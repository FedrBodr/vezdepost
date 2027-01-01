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

import { formatDuration, MobileMediaStrip } from './mobile.media.strip';

beforeEach(cleanup);

const strip = (props: Partial<React.ComponentProps<typeof MobileMediaStrip>>) =>
  render(
    <MobileMediaStrip
      media={[]}
      pending={[]}
      onAdd={vi.fn()}
      onRemove={vi.fn()}
      onCancel={vi.fn()}
      {...props}
    />
  );
const video = () => document.querySelector('video');

describe('formatDuration', () => {
  it('drops the fraction and adds hours only when needed', () => {
    expect(formatDuration(11.9)).toBe('0:11');
    expect(formatDuration(75)).toBe('1:15');
    expect(formatDuration(3671)).toBe('1:01:11');
  });
});

describe('MobileMediaStrip', () => {
  it('names the stage of every file and cancels the chosen one', () => {
    const onCancel = vi.fn();
    strip({
      onCancel,
      pending: [
        { key: 'a', phase: 'sending', percent: 42 },
        { key: 'b', phase: 'waiting', percent: 0 },
        { key: 'c', phase: 'saving', percent: 100 },
        { key: 'd', phase: 'processing', percent: 100, mediaId: 'm1' },
      ],
    });
    for (const label of ['42 %', 'Ждёт', 'Сохраняем…', 'Обработка']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Отменить загрузку' })[1]
    );
    expect(onCancel.mock.calls).toEqual([['b']]);
  });

  it('shows the frame of a video over the icon, with its length', () => {
    strip({ media: [{ id: 'v', path: '/u/a.mp4' }] });
    expect(video()!.getAttribute('src')).toBe('/u/a.mp4#t=0.1');
    expect(video()!.getAttribute('preload')).toBe('metadata');
    expect(video()!.hasAttribute('playsinline')).toBe(true);
    // Beneath, not on top: iPhone may never report that the frame has loaded.
    expect(
      screen.getByText('🎬').compareDocumentPosition(video()!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    Object.defineProperty(video(), 'duration', { value: 11.9 });
    fireEvent.loadedMetadata(video()!);
    expect(screen.getByText('0:11')).toBeTruthy();
    expect(screen.getByText('🎬')).toBeTruthy();
  });

  it('shows no length when the browser could not read it', () => {
    strip({ media: [{ id: 'v', path: '/u/a.mp4' }] });
    Object.defineProperty(video(), 'duration', { value: Infinity });
    fireEvent.loadedMetadata(video()!);
    expect(screen.queryByText(/\d:\d\d/)).toBeNull();
  });

  it('falls back to the icon when the video cannot be shown', () => {
    strip({ media: [{ id: 'v', path: '/u/a.mp4' }] });
    fireEvent.error(video()!);
    expect(video()).toBeNull();
    expect(screen.getByText('🎬')).toBeTruthy();
  });

  it('removes a ready file and hands over the picked ones', () => {
    const onRemove = vi.fn();
    const onAdd = vi.fn();
    strip({ media: [{ id: 'i', path: '/a.jpg' }], onRemove, onAdd });
    fireEvent.click(screen.getByRole('button', { name: 'Убрать' }));
    expect(onRemove).toHaveBeenCalledWith('i');
    const file = new File(['x'], 'b.jpg');
    fireEvent.change(screen.getByLabelText('Добавить фото или видео'), {
      target: { files: [file] },
    });
    expect(onAdd).toHaveBeenCalledWith([file]);
  });
});
