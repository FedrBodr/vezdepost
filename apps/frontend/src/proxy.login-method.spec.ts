import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proxy } from './proxy';

const iphone =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const token = (payload: unknown) =>
  [
    'header',
    Buffer.from(JSON.stringify(payload)).toString('base64url'),
    'signature',
  ].join('.');

const open = (path: string, headers: Record<string, string> = {}) =>
  proxy(
    new NextRequest(`https://app.example.test${path}`, {
      headers: { 'user-agent': iphone, ...headers },
    })
  );

const hint = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((value) => value.startsWith('vz-login-method='));

describe('proxy remembers the last sign-in method', () => {
  const env = {
    FRONTEND_URL: process.env.FRONTEND_URL,
    MOBILE_ROUTE_ENABLED: process.env.MOBILE_ROUTE_ENABLED,
  };
  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://app.example.test';
    process.env.MOBILE_ROUTE_ENABLED = 'true';
  });
  afterEach(() => {
    vi.restoreAllMocks();
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it.each(['/launches', '/', '/m', '/auth/login', '/auth/logout', '/settings'])(
    'on %s of a signed-in browser',
    async (path) => {
      const value = hint(
        await open(path, {
          cookie: `auth=${token({ providerName: 'GOOGLE' })}`,
        })
      );
      expect(value).toContain('vz-login-method=GOOGLE;');
      expect(value).toContain('Path=/');
      expect(value).toContain('Max-Age=31536000');
      expect(value).toContain('HttpOnly');
      expect(value).toContain('Secure');
      expect(value?.toLowerCase()).toContain('samesite=lax');
      // only this host: the landing and other subdomains never receive it
      expect(value).not.toContain('Domain');
    }
  );

  it('is not secure-only when the app runs on plain http', async () => {
    process.env.FRONTEND_URL = 'http://localhost:4007';
    const value = hint(
      await open('/launches', {
        cookie: `auth=${token({ providerName: 'LOCAL' })}`,
      })
    );
    expect(value).toContain('vz-login-method=LOCAL;');
    expect(value).not.toContain('Secure');
  });

  it('also from an expired session', async () => {
    const auth = token({ providerName: 'LOCAL', exp: 1 });
    expect(hint(await open('/launches', { cookie: `auth=${auth}` }))).toContain(
      'vz-login-method=LOCAL;'
    );
  });

  it('replaces the method after a sign-in with another one', async () => {
    const auth = token({ providerName: 'LOCAL' });
    expect(
      hint(
        await open('/auth/login', {
          cookie: `vz-login-method=GOOGLE; auth=${auth}`,
        })
      )
    ).toContain('vz-login-method=LOCAL;');
  });

  it('only from the auth cookie, never from the header or the address', async () => {
    const auth = token({ providerName: 'GOOGLE' });
    expect(hint(await open('/auth/login'))).toBeUndefined();
    expect(hint(await open('/launches', { auth }))).toBeUndefined();
    expect(hint(await open(`/launches?loggedAuth=${auth}`))).toBeUndefined();
  });

  it.each([
    ['a broken token', 'garbage'],
    ['a token without a method', token({ id: '1', email: 'a@b.c' })],
    ['an unknown method', token({ providerName: '<script>' })],
  ])('%s leaves the previous value alone', async (_name, auth) => {
    const response = await open('/launches', {
      cookie: `vz-login-method=GOOGLE; auth=${auth}`,
    });
    expect(response.headers.get('location')).toBe('https://app.example.test/m');
    expect(hint(response)).toBeUndefined();
  });

  it('never affects where the person goes, the log or the rest of the answer', async () => {
    const log = (['log', 'info', 'warn', 'error'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => undefined)
    );
    const paths = [
      '/',
      '/launches',
      '/m',
      '/auth',
      '/auth/logout',
      '/settings',
    ];
    const answers = async (auth: string, signedIn = true) =>
      Promise.all(
        paths.map(async (path) => {
          const response = await open(
            path,
            signedIn ? { cookie: `auth=${auth}` } : {}
          );
          return {
            status: response.status,
            location: response.headers.get('location'),
            cookies: response.headers
              .getSetCookie()
              .filter((value) => !value.startsWith('vz-login-method='))
              .map((value) => value.replace(/Expires=[^;]+/, '')),
            // Next keeps the request itself in these and never sends them out
            headers: [...response.headers]
              .filter(([key]) => !key.startsWith('x-middleware-request-'))
              .map(([key, value]) => key + value),
          };
        })
      );
    const compared = (list: Awaited<ReturnType<typeof answers>>) =>
      list.map(({ status, location, cookies }) => ({
        status,
        location,
        cookies,
      }));

    const secret = token({
      id: 'secret-id',
      email: 'secret@example.test',
      isSuperAdmin: true,
      providerName: 'GOOGLE',
    });
    const known = await answers(secret);
    expect(compared(known)).toEqual(compared(await answers('garbage')));

    const sent = JSON.stringify(known);
    for (const part of ['secret', ...secret.split('.').slice(1)]) {
      expect(sent).not.toContain(part);
    }
    for (const spy of log) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
