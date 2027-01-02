import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const xhrFetch = vi.hoisted(() => vi.fn());
vi.mock('./xhr.fetch', () => ({ xhrFetch }));

import { customFetch } from './custom.fetch.func';

const fetchMock = vi.fn();

beforeEach(() => {
  xhrFetch.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('customFetch', () => {
  it('uses XHR only when onUploadProgress is given', async () => {
    const plain = { status: 200 };
    const uploaded = { status: 201 };
    fetchMock.mockResolvedValue(plain);
    xhrFetch.mockResolvedValue(uploaded);
    const afterRequest = vi.fn(async () => true);
    const request = customFetch(
      { baseUrl: 'https://api', afterRequest },
      'token',
      'org'
    );

    expect(await request('/posts', { method: 'POST', body: '{}' })).toBe(plain);
    expect(xhrFetch).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith('https://api/posts', {
      credentials: 'include',
      method: 'POST',
      body: '{}',
      headers: {
        showorg: 'org',
        'Content-Type': 'application/json',
        Accept: 'application/json',
        auth: 'token',
      },
      cache: 'no-store',
    });

    fetchMock.mockClear();
    const body = new FormData();
    const onUploadProgress = vi.fn();
    expect(
      await request('/media', { method: 'POST', body, onUploadProgress })
    ).toBe(uploaded);
    expect(fetchMock).not.toHaveBeenCalled();
    const [url, init] = xhrFetch.mock.calls[0];
    expect(url).toBe('https://api/media');
    expect(init).toMatchObject({
      credentials: 'include',
      method: 'POST',
      body,
      onUploadProgress,
    });
    // The browser adds the multipart boundary itself.
    expect(init.headers).toEqual({
      showorg: 'org',
      Accept: 'application/json',
      auth: 'token',
    });
    expect(afterRequest).toHaveBeenLastCalledWith(
      '/media',
      expect.anything(),
      uploaded
    );
  });

  it('keeps the progress when beforeRequest replaces the options', async () => {
    xhrFetch.mockResolvedValue({ status: 201 });
    const onUploadProgress = vi.fn();
    await customFetch({
      baseUrl: 'https://api',
      beforeRequest: async () => ({ method: 'PUT' }),
    })('/media', { method: 'POST', onUploadProgress });
    expect(xhrFetch.mock.calls[0][1]).toMatchObject({
      method: 'PUT',
      onUploadProgress,
    });
  });

  it('holds an answer that afterRequest has dealt with, unless asked not to', async () => {
    const answer = { status: 402 };
    fetchMock.mockResolvedValue(answer);
    const afterRequest = vi.fn(async () => false);
    const request = customFetch({ baseUrl: 'https://api', afterRequest });
    const soon = (promise: Promise<unknown>) =>
      Promise.race([
        promise,
        new Promise((resolve) => setTimeout(() => resolve('held'), 20)),
      ]);

    expect(await soon(request('/posts', { method: 'POST' }))).toBe('held');
    expect(
      await soon(request('/posts', { method: 'POST', alwaysAnswer: true }))
    ).toBe(answer);
    expect(afterRequest).toHaveBeenCalledTimes(2);
  });

  it('does not wait for the dialog of afterRequest when asked for the answer', async () => {
    const answer = { status: 406 };
    fetchMock.mockResolvedValue(answer);
    const request = customFetch({
      baseUrl: 'https://api',
      afterRequest: () => new Promise<boolean>(() => undefined),
    });
    expect(await request('/posts', { alwaysAnswer: true })).toBe(answer);
  });

  it.each([
    ['/provider/x?loggedAuth=token', 'token'],
    ['/provider/x', undefined],
    ['/providers?loggedAuth=token', undefined],
    ['/launches?loggedAuth=token', undefined],
    ['/modal/dark/all?loggedAuth=token', undefined],
  ])('on %s sends the auth header %s', async (path, auth) => {
    fetchMock.mockResolvedValue({ status: 200 });
    vi.stubGlobal('window', { location: new URL(path, 'https://app') });
    await customFetch({ baseUrl: 'https://api' })('/user/self');
    expect(fetchMock.mock.calls[0][1].headers.auth).toBe(auth);
  });
});
