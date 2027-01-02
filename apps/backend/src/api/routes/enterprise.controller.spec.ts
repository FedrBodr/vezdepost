import { createHmac } from 'node:crypto';
import { sign } from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { EnterpriseController } from './enterprise.controller';

vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { set: vi.fn() },
}));

const payload = {
  id: 'id-fixture',
  name: 'Name',
  saasName: 'saas',
  email: 'user@example.test',
  apiKey: 'api-key-fixture',
  provider: 'telegram',
  redirectUrl: 'https://customer.example/return',
  webhookUrl: 'https://customer.example/webhook',
};

describe('EnterpriseController', () => {
  let organizations: Record<string, ReturnType<typeof vi.fn>>;
  let integrations: Record<string, ReturnType<typeof vi.fn>>;
  let controller: EnterpriseController;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('JWT_SECRET', 'test-secret');
    organizations = {
      createMaxUser: vi.fn(async () => ({ id: 'org-1', apiKey: 'new-key' })),
      getOrgByApiKey: vi.fn(async () => ({ id: 'org-1' })),
    };
    integrations = {
      getPostsForChannel: vi.fn(async () => []),
      deleteChannel: vi.fn(),
    };
    controller = new EnterpriseController(
      {
        isSocialIntegrationAllowedForOrg: () => true,
        getSocialIntegration: () => ({
          generateAuthUrl: async () => ({
            codeVerifier: 'verifier',
            state: 'state',
            url: 'https://provider.example/authorize',
          }),
        }),
      } as never,
      organizations as never,
      integrations as never,
      {} as never
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const expectAccepted = async (token: string) => {
    expect(await controller.createUser(token)).toEqual({
      id: 'org-1',
      apiKey: 'new-key',
    });
    expect(await controller.redirectParams(token)).toBe(
      'https://provider.example/authorize'
    );
    expect(ioRedis.set).toHaveBeenCalledWith(
      'redirect:state',
      payload.redirectUrl,
      'EX',
      3600
    );
    expect(await controller.deleteChannel(token)).toEqual({ success: true });
    expect(integrations.deleteChannel).toHaveBeenCalledWith(
      'org-1',
      payload.id
    );
  };

  it('accepts requests signed with the enterprise key', async () => {
    await expectAccepted(AuthService.signPurposeJWT('enterprise', payload));
  });

  // the formula from docs/devops/access-and-secrets.md
  it('accepts requests signed with the documented key', async () => {
    const key = createHmac('sha256', 'test-secret')
      .update('postiz:enterprise')
      .digest('hex');
    await expectAccepted(sign({ ...payload, purpose: 'enterprise' }, key));
  });

  it('refuses every other token', async () => {
    const tokens = [
      AuthService.signJWT(payload),
      AuthService.signJWT({ ...payload, purpose: 'enterprise' }),
      AuthService.signPurposeJWT('extension_refresh', payload),
      AuthService.signPurposeJWT('team_invite', payload),
      AuthService.signSessionJWT(payload),
      'garbage',
    ];
    for (const token of tokens) {
      expect(await controller.createUser(token)).toEqual({ success: false });
      expect(await controller.redirectParams(token)).toBeUndefined();
      expect(await controller.deleteChannel(token)).toEqual({ success: false });
    }
    expect(organizations.createMaxUser).not.toHaveBeenCalled();
    expect(organizations.getOrgByApiKey).not.toHaveBeenCalled();
    expect(integrations.deleteChannel).not.toHaveBeenCalled();
    expect(ioRedis.set).not.toHaveBeenCalled();
  });
});
