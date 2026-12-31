import { describe, expect, it } from 'vitest';
import { Provider } from '@prisma/client';
import {
  LOGIN_METHODS,
  parseLoginMethod,
  readLoginMethod,
} from './last.login.method';

const token = (payload: unknown) =>
  [
    'header',
    Buffer.from(
      typeof payload === 'string' ? payload : JSON.stringify(payload)
    ).toString('base64url'),
    'signature',
  ].join('.');

describe('last login method', () => {
  it('knows exactly the providers an account can have', () => {
    expect([...LOGIN_METHODS].sort()).toEqual(Object.values(Provider).sort());
  });

  it('reads the method of the account from the session token', () => {
    expect(readLoginMethod(token({ providerName: 'LOCAL' }))).toBe('LOCAL');
    expect(readLoginMethod(token({ providerName: 'GOOGLE' }))).toBe('GOOGLE');
  });

  it('reads a payload with Cyrillic and base64url-only characters', () => {
    const value = token({
      name: 'Алёна ???>>> Ёжик 🦔',
      providerName: 'GOOGLE',
    });
    expect(value.split('.')[1]).toMatch(/[-_]/);
    expect(readLoginMethod(value)).toBe('GOOGLE');
  });

  it.each([
    ['nothing', undefined],
    ['an empty value', ''],
    ['one part', 'garbage'],
    ['not base64', 'a.%%%.c'],
    ['not JSON', token('not json')],
    ['null', token('null')],
    ['a string', token('"LOCAL"')],
    [
      'no method, as after an activation link',
      token({ id: '1', email: 'a@b.c' }),
    ],
    ['an unknown method', token({ providerName: 'VK' })],
    ['another case', token({ providerName: 'google' })],
    ['an object key', token({ providerName: 'constructor' })],
    ['markup', token({ providerName: '<script>' })],
    ['not a string', token({ providerName: ['LOCAL'] })],
  ])('ignores a token with %s', (_name, value) => {
    expect(readLoginMethod(value)).toBeUndefined();
  });

  it('accepts only a known method from the cookie', () => {
    expect(parseLoginMethod('APPLE')).toBe('APPLE');
    for (const value of [undefined, '', 'google', 'constructor', '<script>']) {
      expect(parseLoginMethod(value)).toBeUndefined();
    }
  });
});
