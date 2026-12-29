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
});
