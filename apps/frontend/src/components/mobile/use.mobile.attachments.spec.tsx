// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Call = {
  name: string;
  options: any;
  finish: (media: { id: string; path: string } | null) => void;
  fail: (message: string) => void;
};
const uploads = vi.hoisted(() => ({
  calls: [] as any[],
  resumed: [] as any[],
}));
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
vi.mock('@gitroom/frontend/components/mobile/use.mobile.upload', () => {
  // Like the real one: null as soon as the signal fires.
  const start = (name: string, options: any, list: any[]) =>
    new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => resolve(null));
      list.push({
        name,
        options,
        finish: resolve,
        fail: (message: string) => reject(new Error(message)),
      });
    });
  const hook = {
    upload: (file: File, options: any) =>
      start(file.name, options, uploads.calls),
    resume: (id: string, signal: AbortSignal) =>
      start(id, { signal }, uploads.resumed),
  };
  return { useMobileUpload: () => hook };
});

import { useMobileAttachments } from './use.mobile.attachments';

const calls = uploads.calls as Call[];
const files = (...names: string[]) =>
  names.map((name) => new File(['x'], name, { type: 'image/jpeg' }));
const setup = () => {
  const onReady = vi.fn();
  return { onReady, ...renderHook(() => useMobileAttachments(onReady)) };
};
const phases = (result: any) =>
  result.current.pending.map(({ phase, percent }: any) => [phase, percent]);

beforeEach(() => {
  uploads.calls.length = 0;
  uploads.resumed.length = 0;
});

describe('useMobileAttachments', () => {
  it('shows every picked file at once and uploads one by one', async () => {
    const { result, onReady } = setup();
    act(() => result.current.add(files('a.jpg', 'b.jpg')));
    expect(phases(result)).toEqual([
      ['waiting', 0],
      ['waiting', 0],
    ]);
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].options.onPhase('sending', 42));
    expect(phases(result)).toEqual([
      ['sending', 42],
      ['waiting', 0],
    ]);
    await act(async () => calls[0].finish({ id: 'm1', path: '/a.jpg' }));
    expect(onReady).toHaveBeenCalledWith({ id: 'm1', path: '/a.jpg' });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].name).toBe('b.jpg');
    expect(result.current.pending).toHaveLength(1);
  });

  it('cancels one file and keeps the rest in order', async () => {
    const { result, onReady } = setup();
    act(() => result.current.add(files('a.jpg', 'b.jpg', 'c.jpg')));
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => result.current.cancel(result.current.pending[1].key));
    expect(result.current.pending).toHaveLength(2);
    expect(calls[0].options.signal.aborted).toBe(false);
    await act(async () => calls[0].finish({ id: 'm1', path: '/a.jpg' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].name).toBe('c.jpg');
    await act(async () => calls[1].finish({ id: 'm3', path: '/c.jpg' }));
    expect(onReady.mock.calls.map(([media]) => media.id)).toEqual(['m1', 'm3']);
    expect(result.current.pending).toEqual([]);
    expect(result.current.errors).toEqual([]);
  });

  it('numbers errors only for several files', async () => {
    const { result } = setup();
    act(() => result.current.add(files('a.jpg', 'b.jpg', 'c.jpg')));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0].finish({ id: 'm1', path: '/a.jpg' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => calls[1].fail('Фото больше 10 МБ'));
    expect(result.current.errors.map(({ message }) => message)).toEqual([
      'Файл 2 из 3: Фото больше 10 МБ',
    ]);
    await waitFor(() => expect(calls).toHaveLength(3));
    await act(async () => calls[2].finish(null));

    // New files: the old errors are no longer about anything on the screen.
    act(() => result.current.add(files('d.jpg')));
    expect(result.current.errors).toEqual([]);
    await waitFor(() => expect(calls).toHaveLength(4));
    await act(async () => calls[3].fail('Фото больше 10 МБ'));
    expect(result.current.errors.map(({ message }) => message)).toEqual([
      'Фото больше 10 МБ',
    ]);
  });

  it('cancelAll stops the queue', async () => {
    const { result } = setup();
    act(() => result.current.resume('m0'));
    act(() => result.current.add(files('a.jpg', 'b.jpg')));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => result.current.cancelAll());
    expect(calls[0].options.signal.aborted).toBe(true);
    expect(uploads.resumed[0].options.signal.aborted).toBe(true);
    expect(calls).toHaveLength(1);
    expect(result.current.pending).toEqual([]);
  });

  it('cancelProcessing leaves the files still being sent', async () => {
    const { result } = setup();
    act(() => result.current.resume('m0'));
    act(() => result.current.add(files('a.jpg')));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(result.current.pending[0]).toMatchObject({
      phase: 'processing',
      mediaId: 'm0',
    });
    await act(async () => result.current.cancelProcessing());
    expect(uploads.resumed[0].options.signal.aborted).toBe(true);
    expect(calls[0].options.signal.aborted).toBe(false);
    expect(result.current.pending).toHaveLength(1);
  });

  it('knows the media id once the server is converting', async () => {
    const { result } = setup();
    act(() => result.current.add(files('a.mov')));
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => {
      calls[0].options.onPhase('processing', 100);
      calls[0].options.onProcessing('m1');
    });
    expect(result.current.pending[0]).toMatchObject({
      phase: 'processing',
      mediaId: 'm1',
    });
  });
});
