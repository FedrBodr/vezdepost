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
      'https://app.vezdepost.ru/auth'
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
