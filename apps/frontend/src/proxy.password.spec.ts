import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { proxy } from './proxy';

const open = async (path: string, cookie = '') => {
  const response = await proxy(
    new NextRequest(`https://app.vezdepost.ru${path}`, { headers: { cookie } })
  );
  return response.headers.get('location');
};

describe('the pages that set a password', () => {
  it.each(['/auth/forgot', '/auth/forgot/', '/auth/forgot/aaa.bbb.ccc'])(
    '%s opens with and without a session',
    async (path) => {
      expect(await open(path)).toBeNull();
      expect(await open(path, 'auth=token')).toBeNull();
    }
  );

  it.each([
    '/auth',
    '/auth/login',
    '/auth/activate/aaa.bbb.ccc',
    '/auth/forgotten',
    '/auth/forgot/aaa/bbb',
  ])('%s still leads a signed-in person to the app', async (path) => {
    expect(await open(path, 'auth=token')).toBe('https://app.vezdepost.ru/');
  });
});
