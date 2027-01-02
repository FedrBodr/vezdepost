import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { proxy } from './proxy';

const open = async (path: string, cookie = '') => {
  const response = await proxy(
    new NextRequest(`https://app.example.test${path}`, { headers: { cookie } })
  );
  const set = response.headers.getSetCookie();
  return {
    location: response.headers.get('location'),
    org: set.find((value) => value.startsWith('org=')),
    showorg: set.find((value) => value.startsWith('showorg=')),
  };
};
const days = (cookie: string) =>
  (Date.parse(cookie.match(/Expires=([^;]+)/i)![1]) - Date.now()) / 86400000;

beforeEach(() => {
  vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
  vi.stubEnv('NOT_SECURED', '');
  vi.stubEnv('IS_GENERAL', 'true');
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('an invite link', () => {
  it.each([
    ['signed in', '/?org=invite', 'auth=token'],
    ['signed in, another page', '/settings?org=invite', 'auth=token'],
    ['signed out', '/auth?org=invite', ''],
  ])('%s: is kept for the app to show', async (_name, path, cookie) => {
    const { location, org, showorg } = await open(path, cookie);
    expect(location).toBe('https://app.example.test/');
    expect(org).toContain('org=invite;');
    expect(org).toContain('Path=/');
    expect(org).toContain('Secure');
    expect(org).toContain('HttpOnly');
    expect(org).toContain('Domain=.example.test');
    // as long as the link itself: the address may have to be confirmed first
    expect(days(org!)).toBeGreaterThan(1.99);
    expect(days(org!)).toBeLessThan(2.01);
    expect(showorg).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('opens the app next', async () => {
    const { location, org } = await open('/', 'auth=token; org=invite');
    expect(location).toBe('https://app.example.test/launches');
    expect(org).toBeUndefined();
  });

  it('can be read by the page where cookies do not reach the server', async () => {
    vi.stubEnv('NOT_SECURED', 'true');
    const { org } = await open('/?org=invite', 'auth=token');
    expect(org).toContain('org=invite;');
    expect(org).not.toContain('HttpOnly');
    expect(org).not.toContain('Domain');
  });
});
