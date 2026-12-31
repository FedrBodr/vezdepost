import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { xhrFetch } from './xhr.fetch';

class FakeXhr {
  static last: FakeXhr;
  static created = 0;
  upload: { onprogress?: (event: unknown) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  withCredentials = false;
  status = 0;
  statusText = '';
  responseText = '';
  responseHeaders = '';
  headers: Record<string, string> = {};
  opened?: [string, string];
  sent: unknown;
  constructor() {
    FakeXhr.last = this;
    FakeXhr.created++;
  }
  open(method: string, url: string) {
    this.opened = [method, url];
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name.toLowerCase()] = value;
  }
  getAllResponseHeaders() {
    return this.responseHeaders;
  }
  send(body: unknown) {
    this.sent = body;
  }
  abort() {
    this.onabort?.();
  }
  answer(status: number, body: string, headers = '') {
    this.status = status;
    this.responseText = body;
    this.responseHeaders = headers;
    this.onload?.();
  }
}

beforeEach(() => {
  FakeXhr.created = 0;
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
});
afterEach(() => vi.unstubAllGlobals());

describe('xhrFetch', () => {
  it('reports progress and resolves to a Response', async () => {
    const onUploadProgress = vi.fn();
    const body = new FormData();
    const done = xhrFetch('/media', {
      method: 'POST',
      body,
      headers: { auth: 'token' },
      onUploadProgress,
    });
    const xhr = FakeXhr.last;
    xhr.upload.onprogress?.({ loaded: 50, total: 100 });
    xhr.upload.onprogress?.({ loaded: 100, total: 100 });
    xhr.answer(201, '{"id":"m1"}', 'reload: true\r\nx-a: b: c\r\n');
    const response = await done;

    expect(xhr.opened).toEqual(['POST', '/media']);
    expect(xhr.sent).toBe(body);
    expect(xhr.headers).toEqual({ auth: 'token' });
    expect(onUploadProgress.mock.calls).toEqual([
      [{ loaded: 50, total: 100 }],
      [{ loaded: 100, total: 100 }],
    ]);
    expect(response.status).toBe(201);
    expect(response.headers.get('reload')).toBe('true');
    expect(response.headers.get('x-a')).toBe('b: c');
    expect(await response.json()).toEqual({ id: 'm1' });
  });

  it('gives an empty answer without a body', async () => {
    const done = xhrFetch('/media', { method: 'POST' });
    FakeXhr.last.answer(204, '');
    expect((await done).status).toBe(204);
  });

  it('rejects with a TypeError when the network fails', async () => {
    const done = xhrFetch('/media', { method: 'POST' });
    FakeXhr.last.onerror?.();
    await expect(done).rejects.toBeInstanceOf(TypeError);
  });

  it.each([
    ['a status fetch does not know', 999, ''],
    ['a malformed header', 200, 'bad name: 1\r\n'],
  ])('rejects like a broken connection on %s', async (_what, status, headers) => {
    const done = xhrFetch('/media', { method: 'POST' });
    FakeXhr.last.answer(status, '{}', headers);
    await expect(done).rejects.toBeInstanceOf(TypeError);
  });

  it('forgets the signal once the answer is in', async () => {
    const controller = new AbortController();
    const done = xhrFetch('/media', {
      method: 'POST',
      signal: controller.signal,
    });
    const abort = vi.spyOn(FakeXhr.last, 'abort');
    FakeXhr.last.answer(200, '{}');
    await done;
    controller.abort();
    expect(abort).not.toHaveBeenCalled();
  });

  it('aborts the request and rejects with AbortError', async () => {
    const controller = new AbortController();
    const done = xhrFetch('/media', {
      method: 'POST',
      signal: controller.signal,
    });
    controller.abort();
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not open a request for a signal aborted beforehand', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      xhrFetch('/media', { method: 'POST', signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(FakeXhr.created).toBe(0);
  });

  it('sends cookies when credentials are included', () => {
    void xhrFetch('/media', { method: 'POST', credentials: 'include' });
    expect(FakeXhr.last.withCredentials).toBe(true);
    void xhrFetch('/media', { method: 'POST' });
    expect(FakeXhr.last.withCredentials).toBe(false);
  });
});
