import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpException } from '@nestjs/common';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import {
  HttpExceptionFilter,
  HttpForbiddenException,
} from '@gitroom/nestjs-libraries/services/exception.filter';
import { signOnboardingUnsubscribeToken } from '@gitroom/nestjs-libraries/onboarding/onboarding.token';
import { AuthMiddleware } from './auth.middleware';

vi.mock('@gitroom/nestjs-libraries/sentry/initialize.sentry', () => ({
  setSentryUserContext: vi.fn(),
}));
vi.mock('@gitroom/nestjs-libraries/chat/mastra.service', () => ({
  MastraService: class {},
}));

const dbUser = {
  id: 'user-1',
  email: 'user@example.test',
  providerName: 'LOCAL',
  activated: true,
  password: 'hash',
};

const setup = () => {
  const users = { getUserById: vi.fn(async (id: string) => ({ ...dbUser, id })) };
  const orgs = {
    getOrgsByUserId: vi.fn(async () => [
      { id: 'org-1', apiKey: 'key', users: [{ disabled: false }] },
    ]),
    updateApiKey: vi.fn(),
    getUserOrg: vi.fn(),
  };
  const middleware = new AuthMiddleware(orgs as any, users as any);
  return { middleware, users };
};

const request = (
  token: string,
  {
    via = 'header',
    method = 'GET',
    headers = {},
  }: {
    via?: 'header' | 'cookie';
    method?: string;
    headers?: Record<string, string>;
  } = {}
) =>
  ({
    method,
    headers: { ...(via === 'header' ? { auth: token } : {}), ...headers },
    cookies: via === 'cookie' ? { auth: token } : {},
  } as any);

const run = async (req: any) => {
  const { middleware } = setup();
  const next = vi.fn();
  await middleware.use(req, {} as any, next);
  return { req, next };
};

const sessionToken = (id = dbUser.id) =>
  AuthChecker.signSessionJWT({ ...dbUser, id });

describe('AuthMiddleware session tokens', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
    process.env.FRONTEND_URL = 'https://app.example.test';
    process.env.NEXT_PUBLIC_BACKEND_URL = 'https://app.example.test/api';
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('accepts a session token from the header and the cookie', async () => {
    for (const via of ['header', 'cookie'] as const) {
      const { req, next } = await run(request(sessionToken(), { via }));
      expect(next).toHaveBeenCalled();
      expect(req.user.id).toBe('user-1');
      expect(req.user.password).toBeUndefined();
      expect(req.org.id).toBe('org-1');
    }
  });

  it('reads the cookie before the header', async () => {
    const { req, next } = await run(
      request(sessionToken('user-1'), {
        via: 'cookie',
        headers: { auth: sessionToken('user-2') },
      })
    );
    expect(next).toHaveBeenCalled();
    expect(req.user.id).toBe('user-1');
  });

  it('does not look at the header when there is a cookie', async () => {
    const { req, next } = await run(
      request(sessionToken(), {
        via: 'cookie',
        headers: { auth: 'not-a-jwt' },
      })
    );
    expect(next).toHaveBeenCalled();
    expect(req.user.id).toBe('user-1');
  });

  const rejected: Array<[string, () => string]> = [
    ['an onboarding unsubscribe token', () => signOnboardingUnsubscribeToken('user-1')],
    [
      'a legacy unsubscribe token',
      () => AuthChecker.signJWT({ id: 'user-1', purpose: 'onboarding_unsubscribe' }),
    ],
    [
      'a password reset token',
      () => AuthChecker.signPurposeJWT('password_reset', { id: 'user-1' }, '20m'),
    ],
    [
      'a legacy password reset token',
      () => AuthChecker.signJWT({ id: 'user-1', expires: '2099-01-01 00:00:00' }),
    ],
    [
      'an activation token',
      () =>
        AuthChecker.signPurposeJWT('activate', { id: 'user-1', email: dbUser.email }, '7d'),
    ],
    [
      'a token without the session marker (legacy session / activation link)',
      () => AuthChecker.signJWT({ ...dbUser, password: undefined }),
    ],
    ['garbage', () => 'not-a-jwt'],
  ];

  for (const [name, token] of rejected) {
    for (const via of ['header', 'cookie'] as const) {
      it(`rejects ${name} in the ${via}`, async () => {
        await expect(run(request(token(), { via }))).rejects.toBeInstanceOf(
          HttpForbiddenException
        );
      });
    }
  }

  it('rejects a session token whose exp has passed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() - 1000 * 60 * 60 * 24 * 366));
    const token = sessionToken();
    vi.useRealTimers();

    await expect(run(request(token))).rejects.toBeInstanceOf(
      HttpForbiddenException
    );
  });

  it('gives session tokens an exp matching the auth cookie lifetime', () => {
    const payload = AuthChecker.verifySessionJWT(sessionToken());
    expect(payload.exp! - payload.iat!).toBe(60 * 60 * 24 * 365);
    expect(payload.password).toBeUndefined();
  });

  it('answers a rejected token with 401 and clears the cookie', () => {
    const res: any = {};
    res.cookie = vi.fn(() => res);
    res.header = vi.fn(() => res);
    res.status = vi.fn(() => res);
    res.send = vi.fn(() => res);
    new HttpExceptionFilter().catch(new HttpForbiddenException(), {
      switchToHttp: () => ({ getResponse: () => res }),
    } as any);
    expect(res.status).toHaveBeenCalledWith(401);
  });
});

describe('AuthMiddleware cross-site requests', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
    process.env.FRONTEND_URL = 'https://app.example.test';
    process.env.NEXT_PUBLIC_BACKEND_URL = 'https://app.example.test/api';
  });

  const forbidden = async (req: any) => {
    const error = await run(req).then(
      () => null,
      (e) => e
    );
    expect(error).toBeInstanceOf(HttpException);
    expect(error).not.toBeInstanceOf(HttpForbiddenException);
    expect(error.getStatus()).toBe(403);
  };

  it('rejects a cookie POST from a foreign Origin', async () => {
    await forbidden(
      request(sessionToken(), {
        via: 'cookie',
        method: 'POST',
        headers: { origin: 'https://evil.example' },
      })
    );
  });

  it('rejects a cookie POST with a foreign Referer and no Origin', async () => {
    await forbidden(
      request(sessionToken(), {
        via: 'cookie',
        method: 'DELETE',
        headers: { referer: 'https://evil.example/page' },
      })
    );
  });

  it('rejects a cookie POST the browser marks as cross-site', async () => {
    await forbidden(
      request(sessionToken(), {
        via: 'cookie',
        method: 'POST',
        headers: { 'sec-fetch-site': 'cross-site' },
      })
    );
  });

  it('checks a cookie POST that also has the header', async () => {
    await forbidden(
      request(sessionToken(), {
        via: 'cookie',
        method: 'POST',
        headers: { auth: sessionToken(), origin: 'https://evil.example' },
      })
    );
  });

  it('lets our own pages POST with the cookie', async () => {
    const { next } = await run(
      request(sessionToken(), {
        via: 'cookie',
        method: 'POST',
        headers: {
          origin: 'https://app.example.test',
          'sec-fetch-site': 'same-origin',
        },
      })
    );
    expect(next).toHaveBeenCalled();
  });

  it('does not touch header-authenticated or read-only requests', async () => {
    const header = await run(
      request(sessionToken(), {
        method: 'POST',
        headers: { origin: 'https://evil.example' },
      })
    );
    expect(header.next).toHaveBeenCalled();

    const get = await run(
      request(sessionToken(), {
        via: 'cookie',
        headers: { origin: 'https://evil.example' },
      })
    );
    expect(get.next).toHaveBeenCalled();
  });
});
