import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { proxy } from './proxy';

const iphone =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const request = (
  path: string,
  { auth = true, cookie = '' }: { auth?: boolean; cookie?: string } = {}
) =>
  new NextRequest(`https://app.vezdepost.ru${path}`, {
    headers: {
      'user-agent': iphone,
      cookie: [auth ? 'auth=token' : '', cookie].filter(Boolean).join('; '),
    },
  });

describe('proxy mobile redirect', () => {
  const env = process.env.MOBILE_ROUTE_ENABLED;
  beforeEach(() => {
    process.env.MOBILE_ROUTE_ENABLED = 'true';
  });
  afterEach(() => {
    process.env.MOBILE_ROUTE_ENABLED = env;
  });

  it('sends a logged-in phone from /launches to /m and keeps the query string', async () => {
    const response = await proxy(
      request('/launches?added=telegram&continue=1')
    );
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'https://app.vezdepost.ru/m?added=telegram&continue=1'
    );
  });

  it('auth redirect wins over mobile redirect', async () => {
    const response = await proxy(request('/launches', { auth: false }));
    expect(response.headers.get('location')).toBe(
      'https://app.vezdepost.ru/auth/login'
    );
  });

  it('respects the desktop opt-out cookie', async () => {
    const response = await proxy(
      request('/launches', { cookie: 'vz-desktop=1' })
    );
    expect(response.headers.get('location')).toBeNull();
  });

  it('does nothing when the flag is off', async () => {
    process.env.MOBILE_ROUTE_ENABLED = 'false';
    const response = await proxy(request('/launches'));
    expect(response.headers.get('location')).toBeNull();
  });
});

describe('a sign-in service needs both the path and a code', () => {
  const computer =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
  const generic = process.env.POSTIZ_GENERIC_OAUTH;
  beforeEach(() => {
    delete process.env.POSTIZ_GENERIC_OAUTH;
  });
  afterEach(() => {
    if (generic !== undefined) {
      process.env.POSTIZ_GENERIC_OAUTH = generic;
    }
  });

  const locationOf = async (path: string, userAgent: string) =>
    (
      await proxy(
        new NextRequest(`https://app.vezdepost.ru${path}`, {
          headers: { 'user-agent': userAgent },
        })
      )
    ).headers.get('location');

  it.each([
    ['phone', iphone],
    ['computer', computer],
  ])('does not take a utm tag for a service on a %s', async (_name, agent) => {
    expect(await locationOf('/?utm_source=google', agent)).toBe(
      'https://app.vezdepost.ru/auth?utm_source=google'
    );
    expect(await locationOf('/?utm_source=google&code=1', agent)).toBe(
      'https://app.vezdepost.ru/auth?utm_source=google&code=1'
    );
  });

  it('keeps the provider for a real return from Google and GitHub', async () => {
    expect(
      await locationOf(
        '/integrations/social/google?state=login&code=1',
        computer
      )
    ).toBe(
      'https://app.vezdepost.ru/auth?state=login&code=1&provider=GOOGLE'
    );
    expect(await locationOf('/settings?code=1', computer)).toBe(
      'https://app.vezdepost.ru/auth?code=1&provider=GITHUB'
    );
  });

  it('keeps the generic provider when it is configured', async () => {
    process.env.POSTIZ_GENERIC_OAUTH = 'true';
    expect(await locationOf('/settings?code=1', computer)).toBe(
      'https://app.vezdepost.ru/auth?code=1&provider=GENERIC'
    );
    delete process.env.POSTIZ_GENERIC_OAUTH;
  });

  it('opens plain registration on a computer for /settings without a code', async () => {
    expect(await locationOf('/settings', computer)).toBe(
      'https://app.vezdepost.ru/auth'
    );
  });
});

describe('proxy entry for a signed-out phone', () => {
  const env = {
    MOBILE_ROUTE_ENABLED: process.env.MOBILE_ROUTE_ENABLED,
    FRONTEND_URL: process.env.FRONTEND_URL,
  };
  beforeEach(() => {
    process.env.MOBILE_ROUTE_ENABLED = 'true';
    process.env.FRONTEND_URL = 'https://app.vezdepost.ru';
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  const open = async (
    path: string,
    headers: Record<string, string> = {},
    // behind Caddy the proxy may see an internal address
    origin = 'https://app.vezdepost.ru'
  ) => {
    const location = (
      await proxy(
        new NextRequest(`${origin}${path}`, {
          headers: { 'user-agent': iphone, ...headers },
        })
      )
    ).headers.get('location');
    return location && location.replace(origin, '');
  };

  it('sends a phone without a source to sign-in', async () => {
    expect(await open('/')).toBe('/auth/login');
    expect(await open('/m')).toBe('/auth/login');
  });

  it('sends a phone from the landing or a tagged link to registration', async () => {
    expect(await open('/', { referer: 'https://vezdepost.ru/' })).toBe('/auth');
    expect(await open('/launches?utm_source=vk')).toBe(
      '/auth?utm_source=vk'
    );
  });

  it('takes its own host from FRONTEND_URL, not from the request', async () => {
    expect(
      await open(
        '/',
        { referer: 'https://app.vezdepost.ru/x' },
        'http://localhost:4200'
      )
    ).toBe('/auth/login');
  });

  it('survives a missing FRONTEND_URL and an unreadable referer', async () => {
    delete process.env.FRONTEND_URL;
    expect(await open('/', { referer: 'not a url' })).toBe('/auth/login');
    expect(await open('/', { referer: 'https://vezdepost.ru/' })).toBe('/auth');
  });

  it('prefers sign-in when the phone has signed in before', async () => {
    expect(
      await open('/?utm_source=vk', { cookie: 'vz-returning=1' })
    ).toBe('/auth/login?utm_source=vk');
  });

  it('an invite cookie still opens registration', async () => {
    expect(await open('/?org=x')).toBe('/auth?org=x');
    expect(await open('/', { cookie: 'org=x; vz-returning=1' })).toBe('/auth');
  });

  it('keeps the way back from a sign-in service', async () => {
    expect(await open('/settings?code=1', { cookie: 'vz-returning=1' })).toBe(
      '/auth?code=1&provider=GITHUB'
    );
    expect(await open('/settings')).toBe('/auth/login');
  });

  it('keeps lang through the redirect', async () => {
    expect(await open('/?lang=en')).toBe('/auth/login?lang=en');
  });

  it('leaves the auth pages alone', async () => {
    expect(await open('/auth')).toBeNull();
    expect(await open('/auth?provider=GOOGLE&code=1')).toBeNull();
  });

  it('leaves everyone on registration when the flag is off', async () => {
    process.env.MOBILE_ROUTE_ENABLED = 'false';
    expect(await open('/')).toBe('/auth');
  });

  it('remembers for a year that this browser was signed in', async () => {
    const setCookie = async (path: string, cookie: string) =>
      (
        await proxy(
          new NextRequest(`https://app.vezdepost.ru${path}`, {
            headers: { 'user-agent': iphone, cookie },
          })
        )
      ).headers
        .getSetCookie()
        .find((value) => value.startsWith('vz-returning='));

    for (const path of ['/m', '/launches', '/auth/logout']) {
      const value = await setCookie(path, 'auth=token');
      expect(value, path).toContain('vz-returning=1');
      expect(value, path).toContain('Path=/');
      expect(value, path).toContain('Max-Age=31536000');
      expect(value?.toLowerCase(), path).toContain('samesite=lax');
    }
    expect(await setCookie('/auth', '')).toBeUndefined();
    expect(await setCookie('/auth?loggedAuth=x', '')).toBeUndefined();
  });

  it('reads the session only from the cookie and the header', async () => {
    expect(await open('/launches?loggedAuth=x')).toBe(
      '/auth/login?loggedAuth=x'
    );
    expect(await open('/auth/login?loggedAuth=x')).toBeNull();
    expect(await open('/modal/dark/all?loggedAuth=x')).toBe(
      '/auth/login-required'
    );
    expect(await open('/provider/x?loggedAuth=x')).toBeNull();
  });
});
