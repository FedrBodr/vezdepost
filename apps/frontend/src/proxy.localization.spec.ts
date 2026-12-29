import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { proxy, resolveProxyLanguage } from './proxy';

describe('proxy localization', () => {
  it('gives a valid cookie priority and rejects an invalid cookie to English', () => {
    expect(resolveProxyLanguage('ru', 'en-US').language).toBe('ru');
    expect(resolveProxyLanguage('invalid', 'ru-RU').language).toBe('en');
  });

  it('uses Accept-Language only when no cookie exists', () => {
    expect(resolveProxyLanguage(undefined, 'ru-RU,ru;q=0.9').language).toBe(
      'ru'
    );
    expect(resolveProxyLanguage(undefined, 'bn-BD').language).toBe('en');
    expect(resolveProxyLanguage(undefined, null).language).toBe('en');
  });

  it('persists the detected locale for 365 days on an auth response', async () => {
    const response = await proxy(
      new NextRequest('https://app.vezdepost.ru/auth', {
        headers: { 'accept-language': 'ru-RU,ru;q=0.9' },
      })
    );
    const setCookie = response.headers.get('set-cookie') || '';

    expect(response.cookies.get('i18next')?.value).toBe('ru');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('Max-Age=31536000');
    expect(setCookie.toLowerCase()).toContain('samesite=lax');
    expect(setCookie.toLowerCase()).toContain('secure');
  });
});

describe('proxy language on a phone', () => {
  const env = process.env.MOBILE_ROUTE_ENABLED;
  beforeEach(() => {
    process.env.MOBILE_ROUTE_ENABLED = 'true';
  });
  afterEach(() => {
    if (env === undefined) {
      delete process.env.MOBILE_ROUTE_ENABLED;
    } else {
      process.env.MOBILE_ROUTE_ENABLED = env;
    }
  });

  const iphone =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  const computer =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
  const languageOf = async (
    path: string,
    acceptLanguage: string,
    { cookie = '', userAgent = iphone } = {}
  ) => {
    const response = await proxy(
      new NextRequest(`https://app.vezdepost.ru${path}`, {
        headers: {
          'user-agent': userAgent,
          ...(acceptLanguage ? { 'accept-language': acceptLanguage } : {}),
          ...(cookie ? { cookie } : {}),
        },
      })
    );
    return response.cookies.get('i18next')?.value;
  };

  it.each([
    ['en-US,en;q=0.9', 'ru'],
    ['', 'ru'],
    ['bn-BD', 'ru'],
    ['de-DE', 'de'],
    ['ru-RU', 'ru'],
  ])('opens %j as %s', async (acceptLanguage, expected) => {
    expect(await languageOf('/auth/login', acceptLanguage)).toBe(expected);
  });

  it('puts ?lang above the cookie and the phone language', async () => {
    expect(await languageOf('/auth/login?lang=en', 'ru-RU')).toBe('en');
    expect(
      await languageOf('/auth/login?lang=en', 'ru-RU', {
        cookie: 'i18next=ru',
      })
    ).toBe('en');
  });

  it('ignores an unknown ?lang', async () => {
    expect(await languageOf('/auth/login?lang=xx', 'en-US')).toBe('ru');
    expect(
      await languageOf('/auth/login?lang=xx', 'ru-RU', {
        cookie: 'i18next=de',
      })
    ).toBe('de');
  });

  it('keeps English chosen earlier', async () => {
    expect(
      await languageOf('/auth/login', 'en-US', {
        cookie: 'i18next=en; i18next-source=chosen',
      })
    ).toBe('en');
  });

  it('leaves the consent screen of outside clients alone', async () => {
    expect(await languageOf('/oauth/authorize', 'en-US')).toBe('en');
    expect(await languageOf('/oauth/authorize?lang=de', 'en-US')).toBe('en');
  });

  it('leaves computers alone, except for a chosen ?lang', async () => {
    expect(
      await languageOf('/auth', 'en-US', { userAgent: computer })
    ).toBe('en');
    expect(
      await languageOf('/auth?lang=en', 'ru-RU', { userAgent: computer })
    ).toBe('en');
  });

  it('keeps the phone language when the flag is off', async () => {
    process.env.MOBILE_ROUTE_ENABLED = 'false';
    expect(await languageOf('/auth', 'en-US')).toBe('en');
  });
});

describe('proxy language source', () => {
  const visit = async (
    path: string,
    acceptLanguage: string,
    cookies: Record<string, string> = {}
  ) => {
    const response = await proxy(
      new NextRequest(`https://app.vezdepost.ru${path}`, {
        headers: {
          'accept-language': acceptLanguage,
          cookie: Object.entries(cookies)
            .map(([name, value]) => `${name}=${value}`)
            .join('; '),
        },
      })
    );
    const jar = { ...cookies };
    for (const name of ['i18next', 'i18next-source']) {
      const set = response.cookies.get(name);
      if (set) {
        jar[name] = set.value;
      }
    }
    return {
      language: jar['i18next'],
      source: jar['i18next-source'],
      header: response.headers.get(
        'x-middleware-request-x-i18next-current-language'
      ),
      location: response.headers.get('location'),
      response,
      jar,
    };
  };

  it('switches the English guessed in the past to Russian, once', async () => {
    const first = await visit('/auth', 'en-US', { i18next: 'en' });
    expect(first).toMatchObject({
      language: 'ru',
      source: 'auto',
      header: 'ru',
    });

    // the person goes back to English in the app
    const chosen = { i18next: 'en', 'i18next-source': 'chosen' };
    expect(await visit('/auth', 'en-US', chosen)).toMatchObject({
      language: 'en',
      source: 'chosen',
    });
    // or an old tab, which knows nothing of the mark, writes the language alone
    expect(
      await visit('/auth', 'en-US', { ...first.jar, i18next: 'en' })
    ).toMatchObject({ language: 'en', source: 'auto' });
  });

  it.each([
    // the proxy would have guessed another language, so English was a choice
    ['ru-RU', 'en', 'en', 'chosen'],
    ['de-DE', 'en', 'en', 'chosen'],
    ['en-US', 'de', 'de', 'chosen'],
    ['en-US', 'ru', 'ru', 'chosen'],
    ['de-DE', 'de', 'de', 'auto'],
    ['ru-RU', 'ru', 'ru', 'auto'],
  ])(
    'a %s browser with the old cookie %s keeps %s as %s',
    async (acceptLanguage, cookie, language, source) => {
      expect(
        await visit('/auth', acceptLanguage, { i18next: cookie })
      ).toMatchObject({ language, source });
    }
  );

  it('takes Russian on an English phone for a guess, not a choice', () => {
    expect(resolveProxyLanguage('ru', 'en-US', { phone: true })).toEqual({
      language: 'ru',
      source: 'auto',
    });
  });

  it('treats an unknown mark as no mark', async () => {
    expect(
      await visit('/auth', 'en-US', { i18next: 'en', 'i18next-source': 'x' })
    ).toMatchObject({ language: 'ru', source: 'auto' });
  });

  it('marks a new visitor, whose guessed language is never switched', async () => {
    const first = await visit('/auth', 'en-US');
    expect(first).toMatchObject({ language: 'en', source: 'auto' });
    expect(await visit('/auth', 'en-US', first.jar)).toMatchObject({
      language: 'en',
      source: 'auto',
    });
    const mark = first.response.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith('i18next-source='));
    expect(mark).toMatch(/Path=\/;.*Max-Age=31536000;.*Secure;.*SameSite=lax/i);
    // the switcher in the browser has to overwrite it
    expect(mark).not.toMatch(/httponly/i);
  });

  it('does not let ?lang overwrite a language chosen in the app', async () => {
    expect(
      await visit('/auth?lang=en', 'en-US', {
        i18next: 'ru',
        'i18next-source': 'chosen',
      })
    ).toMatchObject({ language: 'ru', source: 'chosen', header: 'ru' });
  });

  it('follows ?lang over a guessed language, and keeps it later', async () => {
    const first = await visit('/auth?lang=en', 'en-US', { i18next: 'en' });
    expect(first).toMatchObject({ language: 'en', source: 'auto' });
    expect(await visit('/auth', 'en-US', first.jar)).toMatchObject({
      language: 'en',
    });
    expect(
      await visit('/auth?lang=en', 'ru-RU', {
        i18next: 'ru',
        'i18next-source': 'auto',
      })
    ).toMatchObject({ language: 'en', source: 'auto' });
  });

  it('neither switches nor marks the old cookie on the consent screen', async () => {
    expect(
      await visit('/oauth/authorize', 'en-US', { i18next: 'en' })
    ).toMatchObject({ language: 'en', source: undefined });
    expect(await visit('/oauth/authorize', 'en-US')).toMatchObject({
      language: 'en',
      source: 'auto',
    });
  });

  it('never marks a redirect, which does not carry the language', async () => {
    const { location, response } = await visit('/', 'en-US', { i18next: 'en' });
    expect(location).toBe('https://app.vezdepost.ru/auth');
    expect(response.cookies.get('i18next')).toBeUndefined();
    expect(response.cookies.get('i18next-source')).toBeUndefined();
  });

  it.each([
    ['/?lang=en', 'en'],
    ['/?lang=xx', null],
    ['/?utm_source=vk', null],
  ])('a signed-in visitor of %s keeps only the language', async (path, lang) => {
    const { location } = await visit(path, 'ru-RU', { auth: 'token' });
    const url = new URL(location!);
    expect(['/launches', '/analytics']).toContain(url.pathname);
    expect(url.search).toBe(lang ? `?lang=${lang}` : '');
  });
});
