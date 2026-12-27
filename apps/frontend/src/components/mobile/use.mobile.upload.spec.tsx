// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetchMock,
}));

import { useMobileUpload } from './use.mobile.upload';

beforeEach(() => fetchMock.mockReset());

describe('useMobileUpload', () => {
  const mov = () => new File(['v'], 'clip.mov', { type: 'video/quicktime' });
  const answer = (body: unknown) => ({
    ok: true,
    status: 200,
    json: async () => body,
  });

  it('waits until the server has turned an iPhone MOV into MP4', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(
        answer({ id: 'm1', path: '/u/a.mov', status: 'processing' })
      )
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(
        answer({ id: 'm1', path: '/u/a.mov', status: 'processing' })
      )
      .mockResolvedValueOnce(
        answer({ id: 'm1', path: '/u/a.mp4', status: 'ready' })
      );
    const onProcessing = vi.fn();
    const { result } = renderHook(() => useMobileUpload());
    const done = result.current(mov(), onProcessing);
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    await expect(done).resolves.toEqual({ id: 'm1', path: '/u/a.mp4' });
    expect(onProcessing).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenLastCalledWith('/media/m1/status');
  });

  it('cancels the conversion on the server when it is aborted', async () => {
    vi.useFakeTimers();
    const body = { id: 'm1', path: '/u/a.mov', status: 'processing' };
    fetchMock.mockResolvedValue(answer(body));
    const { result } = renderHook(() => useMobileUpload());
    const controller = new AbortController();
    const done = result.current(
      mov(),
      () => controller.abort(),
      controller.signal
    );
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    await expect(done).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith('/media/m1/cancel', {
      method: 'POST',
    });
  });

  it('gives nothing back when "ready" arrives after the cancel', async () => {
    vi.useFakeTimers();
    let finish: (value: unknown) => void = () => undefined;
    fetchMock
      .mockResolvedValueOnce(
        answer({ id: 'm1', path: '/u/a.mov', status: 'processing' })
      )
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValue(answer({ id: 'm1' }));
    const { result } = renderHook(() => useMobileUpload());
    const controller = new AbortController();
    const done = result.current(mov(), vi.fn(), controller.signal);
    await vi.advanceTimersByTimeAsync(2_000);
    vi.useRealTimers();
    expect(fetchMock).toHaveBeenLastCalledWith('/media/m1/status');
    controller.abort();
    finish(answer({ id: 'm1', path: '/u/a.mp4', status: 'ready' }));
    await expect(done).resolves.toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith('/media/m1/cancel', {
      method: 'POST',
    });
  });

  it('explains in Russian why the MOV was not converted', async () => {
    const { result } = renderHook(() => useMobileUpload());
    for (const [processingError, message] of [
      ['TOO_LONG: The video is too long', 'длиннее 5 минут'],
      ['INVALID: The video file is damaged', 'файл повреждён'],
      ['TOO_HEAVY: The video is too heavy', 'Ролик слишком тяжёлый'],
      ['INTERRUPTED: The server was restarted', 'Сервер перезапустился'],
      ['whatever', 'Не удалось обработать видео'],
    ]) {
      fetchMock.mockResolvedValueOnce(
        answer({ id: 'm1', path: '/a.mov', status: 'failed', processingError })
      );
      await expect(result.current(mov())).rejects.toThrow(message);
    }
  });

  it('refuses a MOV over 500 MB before uploading', async () => {
    const big = mov();
    Object.defineProperty(big, 'size', { value: 501 * 1024 * 1024 });
    const { result } = renderHook(() => useMobileUpload());
    await expect(result.current(big)).rejects.toThrow('больше 500 МБ');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the server reason on a 400', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ message: 'Unsupported file type.' }),
    });
    const { result } = renderHook(() => useMobileUpload());
    await expect(
      result.current(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))
    ).rejects.toThrow('Unsupported file type.');
  });

  it('returns id and path on success', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ id: 'm1', path: '/u/a.jpg' }),
    });
    const { result } = renderHook(() => useMobileUpload());
    await expect(
      result.current(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))
    ).resolves.toEqual({ id: 'm1', path: '/u/a.jpg' });
  });
});
