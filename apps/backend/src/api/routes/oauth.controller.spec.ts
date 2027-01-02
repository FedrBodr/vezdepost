import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OAuthService } from '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.service';
import { Reflector } from '@nestjs/core';
import { ThrottlerStorageService } from '@nestjs/throttler';
import { ThrottlerRealIpGuard } from '@gitroom/nestjs-libraries/throttler/throttler.provider';
import { OAuthAuthorizedController, OAuthController } from './oauth.controller';

const repository = {
  getAppByClientId: vi.fn(),
  createAuthorization: vi.fn(),
};
const service = new OAuthService(repository as any);
const controller = new OAuthAuthorizedController(service);
const publicController = new OAuthController(service, {} as any);

const app = {
  id: 'app-1',
  name: 'App',
  clientId: 'pca_1',
  clientSecret: 'secret',
  organizationId: 'org-1',
  dynamic: false,
  redirectUrl: 'https://chatgpt.com/cb',
};
const user = { id: 'user-1', email: 'a@b.c', password: 'hash' } as any;
const own = { id: 'org-1', name: 'Org', apiKey: 'key' } as any;
const other = { id: 'org-2', name: 'Other' } as any;

const answer = (action: 'approve' | 'deny', org: any) =>
  controller.approveOrDeny(
    { client_id: 'pca_1', action, organization_id: org.id },
    user,
    org
  );

beforeEach(() => {
  vi.resetAllMocks();
  repository.getAppByClientId.mockResolvedValue(app);
  repository.createAuthorization.mockResolvedValue({});
  vi.stubEnv('OAUTH_RESTRICT_APPS', 'true');
  vi.stubEnv('OAUTH_TRUSTED_CLIENT_IDS', undefined);
  vi.stubEnv('OPENAI_OAUTH_CLIENT_ID', undefined);
  // fixedEncryption needs a key
  vi.stubEnv('JWT_SECRET', 'test');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('answering an authorization request', () => {
  it.each(['approve', 'deny'] as const)(
    'refuses to %s an app of another organization',
    async (action) => {
      await expect(answer(action, other)).rejects.toMatchObject({
        status: 400,
      });
      expect(repository.createAuthorization).not.toHaveBeenCalled();
    }
  );

  it('approves an app of the same organization', async () => {
    await expect(answer('approve', own)).resolves.toEqual({
      redirect: expect.stringContaining('https://chatgpt.com/cb?code='),
    });
  });

  it('approves a trusted app for any organization', async () => {
    vi.stubEnv('OAUTH_TRUSTED_CLIENT_IDS', 'pca_1');
    await expect(answer('approve', other)).resolves.toHaveProperty('redirect');
  });

  it.each([['org-2'], [undefined]])(
    'does not approve when the screen showed the organization %j',
    async (organization_id) => {
      await expect(
        controller.approveOrDeny(
          { client_id: 'pca_1', action: 'approve', organization_id },
          user,
          own
        )
      ).rejects.toMatchObject({
        status: 409,
        response: { error: 'organization_changed' },
      });
      expect(repository.createAuthorization).not.toHaveBeenCalled();
    }
  );

  it('denies without the organization', async () => {
    await expect(
      controller.approveOrDeny(
        { client_id: 'pca_1', action: 'deny' },
        user,
        own
      )
    ).resolves.toEqual({
      redirect: 'https://chatgpt.com/cb?error=access_denied',
    });
  });

  it('approves any app by default', async () => {
    vi.stubEnv('OAUTH_RESTRICT_APPS', undefined);
    await expect(answer('approve', other)).resolves.toHaveProperty('redirect');
  });
});

describe('describing an authorization request', () => {
  it('adds the kind and the host to the public answer', async () => {
    const result = await publicController.authorize({
      client_id: 'pca_1',
      response_type: 'code',
      redirect_uri: 'https://other.example.com/cb',
    });
    expect(result).toMatchObject({
      app: { name: 'App', clientId: 'pca_1' },
      kind: 'organization',
      host: 'chatgpt.com',
    });
    expect(JSON.stringify(result)).not.toMatch(/secret|org-1/);
  });

  it('tells the signed-in person whose access is given', async () => {
    await expect(controller.access('pca_1', user, own)).resolves.toEqual({
      allowed: true,
      own: true,
      email: 'a@b.c',
      organizationId: 'org-1',
      organization: 'Org',
    });
    await expect(controller.access('pca_1', user, other)).resolves.toEqual({
      allowed: false,
      own: false,
      email: 'a@b.c',
      organizationId: 'org-2',
      organization: 'Other',
    });
  });

  it('does not call an app own only because it is allowed', async () => {
    vi.stubEnv('OAUTH_RESTRICT_APPS', undefined);
    await expect(controller.access('pca_1', user, other)).resolves.toMatchObject(
      { allowed: true, own: false }
    );
  });

  // Prisma ignores an undefined condition and finds any app
  it.each([[undefined], [''], [['pca_1', 'pca_2']]])(
    'rejects %j instead of a client id',
    async (clientId) => {
      await expect(
        controller.access(clientId as any, user, own)
      ).rejects.toMatchObject({ status: 400 });
      expect(repository.getAppByClientId).not.toHaveBeenCalled();
    }
  );

  it('rejects an unknown client', async () => {
    repository.getAppByClientId.mockResolvedValue(null);
    await expect(controller.access('nope', user, own)).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('how often a client can register', () => {
  const handler = OAuthController.prototype.register;
  const setting = (name: string) =>
    Reflect.getMetadata(`THROTTLER:${name}default`, handler);
  const storage = new ThrottlerStorageService();

  afterEach(() => storage.onApplicationShutdown());

  it('limits every address on its own', async () => {
    expect(Reflect.getMetadata('__guards__', handler)).toEqual([
      ThrottlerRealIpGuard,
    ]);
    const guard = new ThrottlerRealIpGuard(
      [{ ttl: 3600000, limit: 90 }],
      storage,
      new Reflector()
    );
    await guard.onModuleInit();
    const from = (address: string) =>
      guard.canActivate({
        getHandler: () => handler,
        getClass: () => OAuthController,
        switchToHttp: () => ({
          getRequest: () => ({
            headers: { 'x-forwarded-for': `${address}, 172.18.0.2` },
          }),
          getResponse: () => ({ header: vi.fn() }),
        }),
      } as any);

    for (let i = 0; i < 100; i++) {
      await expect(from('192.0.2.1')).resolves.toBe(true);
    }
    await expect(from('192.0.2.1')).rejects.toMatchObject({ status: 429 });
    await expect(from('192.0.2.2')).resolves.toBe(true);
  });

  it('sets the window and the block explicitly', () => {
    expect(setting('TTL')).toBe(600000);
    expect(setting('BLOCK_DURATION')).toBe(60000);
  });
});
