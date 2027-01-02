import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import { HttpException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationsController } from './integrations.controller';
import { NoAuthIntegrationsController } from './no.auth.integrations.controller';
import { EnterpriseController } from './enterprise.controller';
import { PublicIntegrationsController } from '@gitroom/backend/public-api/routes/v1/public.integrations.controller';

vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
  },
}));

vi.mock('@sentry/nestjs', () => ({
  metrics: { count: vi.fn() },
}));

const allowedOrg = { id: 'org-1' } as never;
const otherOrg = { id: 'org-2' } as never;

const expectIntegrationNotAvailable = async (action: Promise<unknown>) => {
  let thrown: unknown;
  try {
    await action;
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toBeInstanceOf(HttpException);
  expect((thrown as HttpException).getStatus()).toBe(403);
  expect((thrown as Error).message).toBe('Integration not available');
};

describe('YouTube for one organization', () => {
  let manager: IntegrationManager;
  let controller: IntegrationsController;
  let generateAuthUrl: MockInstance;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ENABLED_SOCIAL_INTEGRATIONS', 'telegram,youtube');
    vi.stubEnv('YOUTUBE_ORG_IDS', 'org-1');
    vi.stubEnv('JWT_SECRET', 'test-secret');
    manager = new IntegrationManager();
    controller = new IntegrationsController(
      manager,
      {} as never,
      {} as never,
      {} as never
    );
    generateAuthUrl = vi
      .spyOn(manager.getSocialIntegration('youtube'), 'generateAuthUrl')
      .mockResolvedValue({
        codeVerifier: 'code-verifier-fixture',
        state: 'state-fixture',
        url: 'https://google.example/authorize',
      });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('starts the connection only for the listed organization', async () => {
    await expectIntegrationNotAvailable(
      controller.getIntegrationUrl(
        'youtube',
        '',
        '',
        '',
        '',
        otherOrg,
        { cookie: vi.fn() } as never
      )
    );
    expect(generateAuthUrl).not.toHaveBeenCalled();

    await expect(
      controller.getIntegrationUrl(
        'youtube',
        '',
        '',
        '',
        '',
        allowedOrg,
        { cookie: vi.fn() } as never
      )
    ).resolves.toEqual({ url: 'https://google.example/authorize' });
  });

  it('refuses another organization in the public API', async () => {
    const publicController = new PublicIntegrationsController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      manager,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );

    await expectIntegrationNotAvailable(
      publicController.getIntegrationUrl('youtube', '', otherOrg)
    );
    expect(generateAuthUrl).not.toHaveBeenCalled();
  });

  it('refuses another organization in the enterprise handoff before the Google screen', async () => {
    const params = AuthService.signPurposeJWT('enterprise', {
      redirectUrl: 'https://customer.example/return',
      apiKey: 'api-key-fixture',
      provider: 'youtube',
      webhookUrl: 'https://customer.example/webhook',
    });
    const getOrgByApiKey = vi.fn().mockResolvedValue(otherOrg);
    const enterprise = new EnterpriseController(
      manager,
      { getOrgByApiKey } as never,
      {} as never,
      {} as never
    );

    await expectIntegrationNotAvailable(enterprise.redirectParams(params));
    expect(generateAuthUrl).not.toHaveBeenCalled();
    expect(ioRedis.set).not.toHaveBeenCalled();

    getOrgByApiKey.mockResolvedValue(allowedOrg);
    await expect(enterprise.redirectParams(params)).resolves.toBe(
      'https://google.example/authorize'
    );
  });

  it('refuses another organization on the way back from Google', async () => {
    const redisState: Record<string, string> = {
      'login:state': 'verifier',
      'organization:state': 'org-2',
    };
    vi.mocked(ioRedis.get).mockImplementation(
      async (key) => redisState[key as string] ?? null
    );
    const authenticate = vi.spyOn(
      manager.getSocialIntegration('youtube'),
      'authenticate'
    );
    const noAuthController = new NoAuthIntegrationsController(
      manager,
      { createOrUpdateIntegration: vi.fn() } as never,
      {} as never,
      { getOrgById: vi.fn() } as never
    );

    await expectIntegrationNotAvailable(
      noAuthController.connectSocialMedia(
        'youtube',
        { state: 'state', code: 'code', timezone: '180' } as never,
        { cookies: { connect_oauth_state: 'state' } } as never
      )
    );
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('refuses to finish the channel choice after the organization left the list', async () => {
    const updateIntegration = vi.fn();
    const service = new IntegrationService(
      {
        getIntegrationById: vi.fn().mockResolvedValue({
          id: 'integration-fixture',
          providerIdentifier: 'youtube',
          inBetweenSteps: true,
          token: 'token-fixture',
        }),
        updateIntegration,
      } as never,
      {} as never,
      manager,
      {} as never,
      {} as never,
      {} as never
    );
    const fetchPageInformation = vi.spyOn(
      manager.getSocialIntegration('youtube') as any,
      'fetchPageInformation'
    );

    await expectIntegrationNotAvailable(
      service.saveProviderPage('org-2', 'integration-fixture', {
        id: 'channel-fixture',
      })
    );
    expect(fetchPageInformation).not.toHaveBeenCalled();
    expect(updateIntegration).not.toHaveBeenCalled();
  });

  it('tells an organization which networks it can not connect, identifiers only', () => {
    const forOther = controller.getAvailability(otherOrg);
    const forAllowed = controller.getAvailability(allowedOrg);

    expect(Object.keys(forOther)).toEqual(['unavailable']);
    expect(forOther.unavailable).toContain('youtube');
    expect(forOther.unavailable).toContain('reddit');
    expect(forOther.unavailable).not.toContain('telegram');
    expect(forAllowed.unavailable).not.toContain('youtube');
    for (const item of forOther.unavailable) {
      expect(manager.getSocialIntegration(item)?.identifier).toBe(item);
    }
  });

  it('serves /integrations/availability itself, not the route of one channel', async () => {
    const app = (
      await Test.createTestingModule({
        controllers: [IntegrationsController],
      }).compile()
    ).createNestApplication();
    app.use((req: any, _res: unknown, next: () => void) => {
      req.org = otherOrg;
      req.user = { id: 'user-fixture' };
      next();
    });
    // the test compiler emits no constructor types, so nothing is injected
    Object.assign(app.get(IntegrationsController), {
      _integrationManager: manager,
      _integrationService: {
        getIntegrationForOrder: () => ({ wrongRoute: true }),
      },
    });
    await app.listen(0, '127.0.0.1');

    try {
      const response = await fetch(
        `${await app.getUrl()}/integrations/availability`
      );
      expect(await response.json()).toEqual({
        unavailable: expect.arrayContaining(['youtube']),
      });
    } finally {
      await app.close();
    }
  });
});
