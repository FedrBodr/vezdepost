// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import Uppy from '@uppy/core';
import { WaitForMediaProcessing } from './uppy.upload';

const upload = (fetch: any) => {
  const uppy = new Uppy({ autoProceed: true });
  // stands for the uploader plugin: the server answers "processing"
  uppy.addUploader(async (ids) => {
    for (const id of ids) {
      uppy.setFileState(id, {
        response: {
          status: 200,
          body: { id: 'm1', name: 'a.mov', status: 'processing' },
        },
      } as any);
    }
  });
  uppy.use(WaitForMediaProcessing as any, {
    fetch,
    interval: 5,
    processingMessage: 'processing',
    fallbackMessage: 'fallback',
    failureMessage: (error: string) => error,
  });
  const complete = new Promise<any>((resolve) => uppy.on('complete', resolve));
  uppy.addFile({ name: 'a.mov', type: 'video/quicktime', data: new Blob(['v']) });
  return { uppy, complete };
};
const answer = (body: unknown) => ({ ok: true, json: async () => body });

describe('WaitForMediaProcessing', () => {
  it('cancels the conversion on the server together with the upload', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      answer({ id: 'm1', name: 'a.mov', status: 'processing' })
    );
    const { uppy, complete } = upload(fetch);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    uppy.cancelAll();
    // the screen is released: "complete" comes, with nothing in it
    expect(await complete).toMatchObject({ successful: [], failed: [] });
    expect(fetch).toHaveBeenLastCalledWith('/media/m1/cancel', {
      method: 'POST',
    });
  });

  it('cancels a conversion that ends at the same moment', async () => {
    let finish: (value: unknown) => void = () => undefined;
    const fetch = vi.fn((_url: string, init?: RequestInit) =>
      init
        ? Promise.resolve({ ok: true })
        : new Promise((resolve) => (finish = resolve))
    );
    const { uppy, complete } = upload(fetch);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    uppy.cancelAll();
    finish(answer({ id: 'm1', name: 'a.mp4', status: 'ready' }));
    expect(await complete).toMatchObject({ successful: [], failed: [] });
    expect(fetch).toHaveBeenLastCalledWith('/media/m1/cancel', {
      method: 'POST',
    });
  });

  it('never cancels a conversion that ran to its end', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      answer({ id: 'm1', name: 'a.mp4', status: 'ready' })
    );
    const { complete } = upload(fetch);
    expect((await complete).successful).toHaveLength(1);
    expect(fetch.mock.calls.every(([, init]) => !init)).toBe(true);
  });
});
