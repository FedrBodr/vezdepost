import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { proxy, resolveProxyLanguage } from './proxy';

describe('proxy localization', () => {
  it('gives a valid cookie priority and rejects an invalid cookie to English', () => {
    expect(resolveProxyLanguage('ru', 'en-US')).toBe('ru');
    expect(resolveProxyLanguage('invalid', 'ru-RU')).toBe('en');
  });

  it('uses Accept-Language only when no cookie exists', () => {
    expect(resolveProxyLanguage(undefined, 'ru-RU,ru;q=0.9')).toBe('ru');
    expect(resolveProxyLanguage(undefined, 'bn-BD')).toBe('en');
    expect(resolveProxyLanguage(undefined, null)).toBe('en');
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
      await languageOf('/auth/login', 'en-US', { cookie: 'i18next=en' })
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
