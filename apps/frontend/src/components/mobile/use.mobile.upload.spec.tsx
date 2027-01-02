// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@gitroom/react/translation/i18next', async () => {
  const { default: ru } = await import(
    '@gitroom/react/translation/locales/ru/translation.json'
  );
  return {
    default: {
      t: (key: string, fallback: string) =>
        (ru as Record<string, string>)[key] || fallback,
    },
  };
});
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
    const done = result.current.upload(mov(), { onProcessing });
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
    const done = result.current.upload(mov(), {
      onProcessing: () => controller.abort(),
      signal: controller.signal,
    });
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
    const done = result.current.upload(mov(), {
      signal: controller.signal,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    vi.useRealTimers();
    expect(fetchMock).toHaveBeenLastCalledWith('/media/m1/status');
    controller.abort();
    finish(answer({ id: 'm1', path: '/u/a.mp4', status: 'ready' }));
    await expect(done).resolves.toBeNull();
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith('/media/m1/cancel', {
        method: 'POST',
      })
    );
  });

  it('explains in Russian why the MOV was not converted', async () => {
    const { result } = renderHook(() => useMobileUpload());
    for (const [processingError, message] of [
      [
        'TOO_LONG: The video is too long',
        'Видео длиннее 5 минут — сократите его или пришлите в формате MP4',
      ],
      [
        'TOO_LARGE: Too large',
        'Видео больше 500 МБ — сократите его или пришлите в формате MP4',
      ],
      ['INVALID: The video file is damaged', 'файл повреждён'],
      ['TOO_HEAVY: The video is too heavy', 'Ролик слишком тяжёлый'],
      ['INTERRUPTED: The server was restarted', 'Сервер перезапустился'],
      ['whatever', 'Не удалось обработать видео'],
    ]) {
      fetchMock.mockResolvedValueOnce(
        answer({ id: 'm1', path: '/a.mov', status: 'failed', processingError })
      );
      await expect(result.current.upload(mov())).rejects.toThrow(message);
    }
  });

  it('refuses a MOV over 500 MB before uploading', async () => {
    const big = mov();
    Object.defineProperty(big, 'size', { value: 501 * 1024 * 1024 });
    const { result } = renderHook(() => useMobileUpload());
    await expect(result.current.upload(big)).rejects.toThrow('больше 500 МБ');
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
      result.current.upload(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))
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
      result.current.upload(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))
    ).resolves.toEqual({ id: 'm1', path: '/u/a.jpg' });
  });

  // A fetch that stays open until the test answers it.
  const pendingUpload = () => {
    const request: {
      init: any;
      respond: (value: unknown) => void;
      fail: (error: Error) => void;
    } = { init: null, respond: () => undefined, fail: () => undefined };
    fetchMock.mockImplementationOnce((_url: string, init: any) => {
      request.init = init;
      return new Promise((resolve, reject) => {
        request.respond = resolve;
        request.fail = reject;
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError'))
        );
      });
    });
    return request;
  };
  const mp4 = () => new File(['v'], 'a.mp4', { type: 'video/mp4' });

  it('reports percent, then saving, then processing', async () => {
    vi.useFakeTimers();
    const request = pendingUpload();
    const onPhase = vi.fn();
    const onProcessing = vi.fn();
    const { result } = renderHook(() => useMobileUpload());
    const done = result.current.upload(mov(), { onPhase, onProcessing });
    await vi.advanceTimersByTimeAsync(0);
    request.init.onUploadProgress({ loaded: 50, total: 100 });
    request.init.onUploadProgress({ loaded: 999, total: 1000 });
    request.init.onUploadProgress({ loaded: 100, total: 100 });
    fetchMock.mockResolvedValueOnce(
      answer({ id: 'm1', path: '/u/a.mp4', status: 'ready' })
    );
    request.respond(answer({ id: 'm1', path: '/a.mov', status: 'processing' }));
    await vi.advanceTimersByTimeAsync(3_000);
    vi.useRealTimers();
    await done;
    expect(onPhase.mock.calls).toEqual([
      ['sending', 0],
      ['sending', 50],
      ['sending', 99],
      ['saving', 100],
      ['processing', 100],
    ]);
    expect(onProcessing).toHaveBeenCalledWith('m1');
  });

  it('aborts the request when cancelled while sending', async () => {
    const request = pendingUpload();
    const controller = new AbortController();
    const { result } = renderHook(() => useMobileUpload());
    const done = result.current.upload(mp4(), { signal: controller.signal });
    await vi.waitFor(() => expect(request.init).toBeTruthy());
    request.init.onUploadProgress({ loaded: 50, total: 100 });
    controller.abort();
    await expect(done).resolves.toBeNull();
    expect(request.init.signal.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['ready', '/media/m1', 'DELETE'],
    ['processing', '/media/m1/cancel', 'POST'],
  ])('drops a %s file when cancelled after the last byte', async (status, url, method) => {
    const request = pendingUpload();
    const controller = new AbortController();
    const { result } = renderHook(() => useMobileUpload());
    const done = result.current.upload(mp4(), { signal: controller.signal });
    await vi.waitFor(() => expect(request.init).toBeTruthy());
    request.init.onUploadProgress({ loaded: 100, total: 100 });
    controller.abort();
    // The tile goes away at once, the server is told once it has answered.
    await expect(done).resolves.toBeNull();
    expect(request.init.signal.aborted).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValue(answer({}));
    request.respond(answer({ id: 'm1', path: '/u/a.mp4', status }));
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(url, { method })
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not send a file cancelled beforehand', async () => {
    const controller = new AbortController();
    controller.abort();
    const { result } = renderHook(() => useMobileUpload());
    await expect(
      result.current.upload(mp4(), { signal: controller.signal })
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says the connection was lost', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useMobileUpload());
    await expect(result.current.upload(mp4())).rejects.toThrow(
      'Связь прервалась — добавьте файл ещё раз'
    );
  });

  it('resumes a conversion by id', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(
      answer({ id: 'm1', path: '/u/a.mp4', status: 'ready' })
    );
    const { result } = renderHook(() => useMobileUpload());
    const done = result.current.resume('m1');
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(done).resolves.toEqual({ id: 'm1', path: '/u/a.mp4' });
    expect(fetchMock).toHaveBeenLastCalledWith('/media/m1/status');

    fetchMock.mockResolvedValueOnce(
      answer({ id: 'm1', status: 'failed', processingError: 'INVALID: x' })
    );
    const failed = result.current.resume('m1');
    const check = expect(failed).rejects.toThrow('файл повреждён');
    await vi.advanceTimersByTimeAsync(3_000);
    vi.useRealTimers();
    await check;
  });
});
