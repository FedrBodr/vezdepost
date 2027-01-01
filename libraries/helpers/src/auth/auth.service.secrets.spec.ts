import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService, SecretUnreadableError } from './auth.service';

const first = Buffer.alloc(32, 1).toString('base64');
const second = Buffer.alloc(32, 2).toString('base64');
const fingerprint = (key: string) =>
  createHash('sha256')
    .update(Buffer.from(key, 'base64'))
    .digest('hex')
    .slice(0, 8);

const thrownBy = (run: () => unknown): any => {
  try {
    run();
  } catch (err) {
    return err;
  }
  throw new Error('Nothing was thrown');
};

beforeEach(() => {
  vi.stubEnv('JWT_SECRET', 'jwt-secret-fixture');
  vi.stubEnv('INTEGRATION_SECRETS_KEYS', first);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('sealSecret and openSecret', () => {
  it.each([
    'simple',
    'refresh&&&&device-id',
    'пароль 🔑 密码',
    'x'.repeat(20_000),
    '{"a":"b:c"}',
  ])('returns the value that was sealed (case %#)', (value) => {
    const sealed = AuthService.sealSecret(value, 'token');

    expect(sealed).toMatch(
      new RegExp(`^enc:v1:${fingerprint(first)}:[A-Za-z0-9_-]+$`)
    );
    expect(sealed).not.toContain(value);
    expect(AuthService.openSecret(sealed, 'token')).toBe(value);
  });

  it('never produces the same text twice', () => {
    expect(AuthService.sealSecret('same', 'token')).not.toBe(
      AuthService.sealSecret('same', 'token')
    );
  });

  it.each(['', null, undefined])(
    'keeps an empty value (%s) as it is',
    (value) => {
      expect(AuthService.sealSecret(value, 'token')).toBe(value);
      expect(AuthService.openSecret(value, 'token')).toBe(value);
    }
  );

  it('opens a value without the prefix as it is, without any key', () => {
    vi.stubEnv('INTEGRATION_SECRETS_KEYS', 'broken');

    expect(AuthService.openSecret('eyJhbGciOiJIUzI1NiJ9.e30.x', 'token')).toBe(
      'eyJhbGciOiJIUzI1NiJ9.e30.x'
    );
  });

  it('rejects every changed character', () => {
    const sealed = AuthService.sealSecret('value-fixture', 'token');

    for (let i = 0; i < sealed.length; i++) {
      const changed =
        sealed.slice(0, i) +
        (sealed[i] === 'A' ? 'B' : 'A') +
        sealed.slice(i + 1);
      // a broken prefix makes it a plain value, it is never opened
      if (!changed.startsWith('enc:')) {
        continue;
      }
      expect(
        thrownBy(() => AuthService.openSecret(changed, 'token'))
      ).toBeInstanceOf(SecretUnreadableError);
    }
  });

  it('is bound to the field', () => {
    const sealed = AuthService.sealSecret('value-fixture', 'token');

    expect(
      thrownBy(() => AuthService.openSecret(sealed, 'refreshToken'))
    ).toBeInstanceOf(SecretUnreadableError);
  });

  it.each(['enc:', 'enc:v2:12345678:AAAA', 'enc:v1:zz:AAAA'])(
    'rejects a malformed value %s',
    (value) => {
      expect(
        thrownBy(() => AuthService.openSecret(value, 'token'))
      ).toBeInstanceOf(SecretUnreadableError);
    }
  );

  it('rejects a value too short to hold the nonce and the tag', () => {
    const short = Buffer.alloc(27).toString('base64url');

    expect(
      thrownBy(() =>
        AuthService.openSecret(`enc:v1:${fingerprint(first)}:${short}`, 'token')
      )
    ).toBeInstanceOf(SecretUnreadableError);
  });

  it('refuses to seal a value that already has the prefix', () => {
    const sealed = AuthService.sealSecret('value-fixture', 'token');

    expect(() => AuthService.sealSecret(sealed, 'token')).toThrow();
    expect(() => AuthService.sealSecret('enc:anything', 'token')).toThrow();
  });

  it('names the key and the field in the error, never the value', () => {
    const sealed = AuthService.sealSecret('value-fixture', 'token');
    vi.stubEnv('INTEGRATION_SECRETS_KEYS', second);

    const error = thrownBy(() => AuthService.openSecret(sealed, 'token'));

    expect(error).toBeInstanceOf(SecretUnreadableError);
    expect(error.message).toContain(fingerprint(first));
    expect(error.message).toContain('token');
    expect(error.message).not.toContain(sealed.split(':')[3]);
    expect(error.cause).toBeUndefined();
  });

  it('opens a stored sample, so the format and the fingerprint never drift', () => {
    expect(
      AuthService.openSecret(
        'enc:v1:72cd6e84:BwcHBwcHBwcHBwcHOLv_TSMWmfE7nHbBdo7x8P6Sh9Rjy5GHOUqz4BsQ1xsgeTQJ2bu3ib4',
        'refreshToken'
      )
    ).toBe('sample & значение');
  });
});

describe('the keys', () => {
  it('seals with the first key and still opens with the others', () => {
    const old = AuthService.sealSecret('value-fixture', 'token');
    vi.stubEnv('INTEGRATION_SECRETS_KEYS', `${second}, ${first}`);

    expect(AuthService.sealSecret('x', 'token')).toContain(
      `enc:v1:${fingerprint(second)}:`
    );
    expect(AuthService.openSecret(old, 'token')).toBe('value-fixture');
    expect(AuthService.secretKeys()).toMatchObject({
      source: 'INTEGRATION_SECRETS_KEYS',
      active: fingerprint(second),
    });
  });

  it.each(['', '  '])(
    'derives the key from JWT_SECRET when unset (%j)',
    (value) => {
      vi.stubEnv('INTEGRATION_SECRETS_KEYS', value);
      const sealed = AuthService.sealSecret('value-fixture', 'token');

      expect(AuthService.secretKeys().source).toBe('JWT_SECRET');
      expect(AuthService.openSecret(sealed, 'token')).toBe('value-fixture');

      // an installation that gets its own key later keeps reading the old rows
      vi.stubEnv('INTEGRATION_SECRETS_KEYS', first);
      expect(AuthService.openSecret(sealed, 'token')).toBe('value-fixture');

      vi.stubEnv('JWT_SECRET', 'another');
      expect(() => AuthService.openSecret(sealed, 'token')).toThrow(
        SecretUnreadableError
      );
    }
  );

  it.each([
    ['short', Buffer.alloc(16, 1).toString('base64')],
    ['long', Buffer.alloc(33, 1).toString('base64')],
    ['stray characters', `${first.slice(0, 10)} ${first.slice(10)}`],
    ['no padding', first.replace('=', '')],
    ['trailing comma', `${first},`],
    ['repeated', `${first},${first}`],
  ])('refuses a broken setting: %s', (_name, value) => {
    vi.stubEnv('INTEGRATION_SECRETS_KEYS', value);

    const error = thrownBy(() => AuthService.secretKeys());

    expect(error.message).toContain('INTEGRATION_SECRETS_KEYS');
    expect(error.message).not.toContain(value.slice(0, 10));
  });

  it('refuses to work without any key', () => {
    vi.stubEnv('INTEGRATION_SECRETS_KEYS', '');
    vi.stubEnv('JWT_SECRET', '');

    expect(() => AuthService.secretKeys()).toThrow('JWT_SECRET');
  });
});

describe('openIntegration', () => {
  it('returns an opened copy and leaves the row sealed', () => {
    const row = {
      id: 'channel',
      token: AuthService.sealSecret('access', 'token'),
      refreshToken: AuthService.sealSecret('refresh', 'refreshToken'),
      customInstanceDetails: AuthService.sealSecret(
        'details',
        'customInstanceDetails'
      ),
    };
    const before = { ...row };

    expect(AuthService.openIntegration(row)).toEqual({
      id: 'channel',
      token: 'access',
      refreshToken: 'refresh',
      customInstanceDetails: 'details',
    });
    expect(row).toEqual(before);
  });

  it('accepts a row that mixes both formats, missing fields and no row', () => {
    expect(
      AuthService.openIntegration({
        token: 'plain',
        refreshToken: AuthService.sealSecret('refresh', 'refreshToken'),
        customInstanceDetails: null,
      })
    ).toEqual({
      token: 'plain',
      refreshToken: 'refresh',
      customInstanceDetails: null,
    });
    expect(AuthService.openIntegration({ token: 'plain' } as any)).toEqual({
      token: 'plain',
    });
    expect(AuthService.openIntegration(undefined)).toBeUndefined();
  });
});
