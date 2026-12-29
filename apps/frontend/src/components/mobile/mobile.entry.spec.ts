import { describe, expect, it } from 'vitest';
import { resolveAnonymousEntry } from './mobile.entry';

const iphone =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ipad =
  'Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1';
const computer =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

const entry = (
  path: string,
  overrides: Partial<Parameters<typeof resolveAnonymousEntry>[0]> = {}
) => {
  const url = new URL(path, 'https://app.vezdepost.ru');
  return resolveAnonymousEntry({
    pathname: url.pathname,
    searchParams: url.searchParams,
    appHost: 'app.vezdepost.ru',
    referer: null,
    userAgent: iphone,
    returning: false,
    invited: false,
    enabled: true,
    ...overrides,
  });
};

describe('resolveAnonymousEntry', () => {
  it.each(['/', '/m', '/launches', '/settings'])(
    'opens sign-in for a phone that typed %s',
    (path) => {
      expect(entry(path)).toBe('/auth/login');
    }
  );

  it('opens registration for the root reached from another site', () => {
    expect(entry('/', { referer: 'https://vezdepost.ru/' })).toBe('/auth');
  });

  it.each(['/m', '/launches'])(
    'opens sign-in for %s even when another site links to it',
    (path) => {
      expect(entry(path, { referer: 'https://vezdepost.ru/' })).toBe(
        '/auth/login'
      );
    }
  );

  it('compares the whole referer host, not a part of it', () => {
    expect(entry('/', { referer: 'https://app.vezdepost.ru/x' })).toBe(
      '/auth/login'
    );
    expect(entry('/', { referer: 'https://app.vezdepost.ru.evil.com/' })).toBe(
      '/auth'
    );
  });

  it('treats an unreadable referer as no referer', () => {
    expect(entry('/', { referer: 'not a url' })).toBe('/auth/login');
  });

  it.each(['/?utm_source=vk', '/launches?utm_campaign=belovo'])(
    'opens registration for a tagged link %s',
    (path) => {
      expect(entry(path)).toBe('/auth');
    }
  );

  it('opens sign-in for a phone that signed in before, whatever the link', () => {
    expect(entry('/?utm_source=vk', { returning: true })).toBe('/auth/login');
    expect(
      entry('/', { returning: true, referer: 'https://vezdepost.ru/' })
    ).toBe('/auth/login');
  });

  it('opens registration for an invite even on a returning phone', () => {
    expect(entry('/?org=x', { returning: true })).toBe('/auth');
    expect(entry('/', { returning: true, invited: true })).toBe('/auth');
  });

  it.each([
    ['a computer', { userAgent: computer }],
    ['a tablet', { userAgent: ipad }],
    ['a missing user agent', { userAgent: null }],
    ['the flag being off', { enabled: false }],
  ])('keeps registration for %s', (_name, overrides) => {
    expect(entry('/', { returning: true, ...overrides })).toBe('/auth');
  });
});
