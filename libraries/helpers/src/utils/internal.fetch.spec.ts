import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (): undefined => undefined }),
}));

import { internalFetch } from './internal.fetch';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('internalFetch', () => {
  it('hands a cookie given by the page over to the backend', async () => {
    vi.stubEnv('BACKEND_INTERNAL_URL', 'http://backend.test');
    const fetch = vi.fn(async (..._args: any[]) => ({}));
    vi.stubGlobal('fetch', fetch);

    await internalFetch('/auth/can-register', {
      headers: { cookie: 'org=invite.token' },
    });

    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe('http://backend.test/auth/can-register');
    expect(options.headers.cookie).toBe('org=invite.token');
  });
});
