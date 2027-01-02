import { HttpException } from '@nestjs/common';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import { BadBody } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { NotEnoughScopesFilter } from '@gitroom/nestjs-libraries/integrations/integration.missing.scopes';
import { SkoolProvider } from '@gitroom/nestjs-libraries/integrations/social/skool.provider';
import { NoAuthIntegrationsController } from './no.auth.integrations.controller';

vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: vi.fn(),
    del: vi.fn(),
  },
}));

const organizationId = 'organization-fixture';
const integrationId = 'temporary-integration-fixture';

describe('NoAuthIntegrationsController two-step page loading', () => {
  let provider: {
    isBetweenSteps: boolean;
    refreshCron: boolean;
    isChromeExtension: boolean;
    authenticate: ReturnType<typeof vi.fn>;
    pages: ReturnType<typeof vi.fn>;
  };
  let integrationService: {
    checkPreviousConnections: ReturnType<typeof vi.fn>;
    migrateIntegration: ReturnType<typeof vi.fn>;
    migrateIntegrationOnConnect: ReturnType<typeof vi.fn>;
    createOrUpdateIntegration: ReturnType<typeof vi.fn>;
    getIntegrationById: ReturnType<typeof vi.fn>;
    saveProviderPage: ReturnType<typeof vi.fn>;
  };
  let integrationManager: {
    getAllowedSocialsIntegrations: ReturnType<typeof vi.fn>;
    getSocialIntegration: ReturnType<typeof vi.fn>;
    isSocialIntegrationAllowed: ReturnType<typeof vi.fn>;
    isSocialIntegrationAllowedForOrg: ReturnType<typeof vi.fn>;
  };
  let refreshIntegrationService: {
    startRefreshWorkflow: ReturnType<typeof vi.fn>;
  };
  let controller: NoAuthIntegrationsController;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ioRedis.get).mockImplementation(async (key) => {
      const normalizedKey = String(key);
      if (normalizedKey === 'login:oauth-state') return 'pkce-verifier';
      if (normalizedKey === 'organization:oauth-state') return organizationId;
      return null;
    });

    provider = {
      isBetweenSteps: true,
      refreshCron: true,
      isChromeExtension: false,
      authenticate: vi.fn().mockResolvedValue({
        id: 'vk-group-oauth:42',
        name: 'VK administrator fixture',
        picture: '',
        username: 'vk-admin-fixture',
        accessToken: 'access-token-fixture',
        refreshToken: 'refresh-token-fixture',
        expiresIn: 3600,
      }),
      pages: vi.fn(),
    };
    integrationService = {
      checkPreviousConnections: vi.fn().mockResolvedValue(false),
      migrateIntegration: vi.fn(),
      migrateIntegrationOnConnect: vi.fn(),
      createOrUpdateIntegration: vi.fn().mockResolvedValue({
        id: integrationId,
        inBetweenSteps: true,
        token: 'stored-access-token-fixture',
        refreshToken: 'stored-refresh-token-fixture',
      }),
      getIntegrationById: vi.fn().mockResolvedValue({
        id: integrationId,
        internalId: 'extension-account-fixture',
        providerIdentifier: 'skool',
      }),
      saveProviderPage: vi.fn(),
    };
    refreshIntegrationService = {
      startRefreshWorkflow: vi.fn().mockResolvedValue(undefined),
    };
    integrationManager = {
      getAllowedSocialsIntegrations: vi.fn().mockReturnValue(['vk-group']),
      getSocialIntegration: vi.fn().mockReturnValue(provider),
      isSocialIntegrationAllowed: vi.fn().mockReturnValue(true),
      isSocialIntegrationAllowedForOrg: vi.fn().mockReturnValue(true),
    };
    const organizationService = {
      getOrgById: vi.fn().mockResolvedValue({
        id: organizationId,
        isTrailing: false,
        apiKey: 'api-key-fixture',
      }),
    };

    controller = new NoAuthIntegrationsController(
      integrationManager as never,
      integrationService as never,
      refreshIntegrationService as never,
      organizationService as never
    );
  });

  const connect = () =>
    controller.connectSocialMedia(
      'vk-group',
      {
        state: 'oauth-state',
        code: 'authorization-code&&&&device-id',
        timezone: '180',
      } as never,
      { cookies: { connect_oauth_state: 'oauth-state' } } as never
    );

  it('rejects a connect whose state does not match the browser cookie', async () => {
    let thrown: unknown;
    try {
      await controller.connectSocialMedia(
        'vk-group',
        {
          state: 'oauth-state',
          code: 'authorization-code&&&&device-id',
          timezone: '180',
        } as never,
        { cookies: { connect_oauth_state: 'attacker-different-state' } } as never
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(HttpException);
    expect((thrown as HttpException).getStatus()).toBe(400);
    expect(provider.authenticate).not.toHaveBeenCalled();
  });

  it('rejects a connect that carries no state cookie at all', async () => {
    let thrown: unknown;
    try {
      await controller.connectSocialMedia(
        'vk-group',
        {
          state: 'oauth-state',
          code: 'authorization-code&&&&device-id',
          timezone: '180',
        } as never,
        { cookies: {} } as never
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(HttpException);
    expect((thrown as HttpException).getStatus()).toBe(400);
    expect(provider.authenticate).not.toHaveBeenCalled();
  });

  it('does not require a state cookie for custom-field providers', async () => {
    provider.customFields = true as never;
    provider.pages.mockResolvedValue([]);

    await expect(
      controller.connectSocialMedia(
        'vk-group',
        {
          state: 'oauth-state',
          code: 'authorization-code&&&&device-id',
          timezone: '180',
        } as never,
        { cookies: {} } as never
      )
    ).resolves.toBeDefined();
    expect(provider.authenticate).toHaveBeenCalled();
  });

  it.each([
    [undefined, { msg: 'Refused by the platform' }],
    [true, { msg: 'Refused by the platform', showToUser: true }],
  ])(
    'marks a refusal as written for the user only when the provider says so (%s)',
    async (showConnectionErrors, body) => {
      Object.assign(provider, { showConnectionErrors });
      provider.authenticate.mockResolvedValue('Refused by the platform');

      const error = await connect().catch((err) => err);
      const json = vi.fn();
      const status = vi.fn().mockReturnValue({ json });
      new NotEnoughScopesFilter().catch(error, {
        switchToHttp: () => ({ getResponse: () => ({ status }) }),
      } as never);

      expect(status).toHaveBeenCalledExactlyOnceWith(409);
      expect(json).toHaveBeenCalledExactlyOnceWith(body);
    }
  );

  it('returns a genuine empty managed-community list', async () => {
    provider.pages.mockResolvedValue([]);

    await expect(connect()).resolves.toEqual(
      expect.objectContaining({
        id: integrationId,
        inBetweenSteps: true,
        pages: [],
      })
    );
    expect(provider.pages).toHaveBeenCalledExactlyOnceWith(
      'access-token-fixture'
    );
    expect(
      refreshIntegrationService.startRefreshWorkflow
    ).not.toHaveBeenCalled();
  });

  it('omits returnURL when none was stored', async () => {
    provider.pages.mockResolvedValue([]);

    expect(await connect()).not.toHaveProperty('returnURL');
  });

  it('returns a safe HTTP 400 instead of disguising a page failure as empty', async () => {
    provider.pages.mockRejectedValue(
      new BadBody(
        'vk-group',
        '{"token":"raw-upstream-secret"}',
        'raw-upstream-body',
        'VK groups.get failed with error 100'
      )
    );

    let thrown: unknown;
    try {
      await connect();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(HttpException);
    expect((thrown as HttpException).getStatus()).toBe(400);
    expect((thrown as Error).message).toBe(
      'Could not load managed VK communities. Reconnect VK Group and try again.'
    );
    expect(JSON.stringify(thrown)).not.toContain('raw-upstream-secret');
    expect(JSON.stringify(thrown)).not.toContain('raw-upstream-body');
    expect(
      refreshIntegrationService.startRefreshWorkflow
    ).not.toHaveBeenCalled();
  });

  it('returns the safe selection reconnect error without raw provider details', async () => {
    integrationService.saveProviderPage.mockRejectedValue(
      new HttpException(
        'Reconnect VK Group through VK authorization and try again.',
        400
      )
    );

    let thrown: unknown;
    try {
      await controller.saveProviderPage(integrationId, {
        state: 'oauth-state',
        raw: 'raw-provider-body-fixture',
      });
    } catch (error) {
      thrown = error;
    }

    expect(integrationService.saveProviderPage).toHaveBeenCalledExactlyOnceWith(
      organizationId,
      integrationId,
      { state: 'oauth-state', raw: 'raw-provider-body-fixture' }
    );
    expect(thrown).toBeInstanceOf(HttpException);
    expect((thrown as HttpException).getStatus()).toBe(400);
    expect((thrown as Error).message).toBe(
      'Reconnect VK Group through VK authorization and try again.'
    );
    expect(JSON.stringify(thrown)).not.toContain('raw-provider-body-fixture');
  });
});

describe('NoAuthIntegrationsController browser extension', () => {
  const cookies = { client_id: 'client-fixture', auth_token: 'auth-fixture' };
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64');
  const tokenPayload = {
    integrationId,
    organizationId,
    internalId: 'skool-account',
    provider: 'skool',
  };
  const invalidCookies: [string, string | undefined][] = [
    ['nothing', undefined],
    ['not JSON', Buffer.from('not json').toString('base64')],
    ['null', encode(null)],
    ['an array', encode(['client_id', 'auth_token'])],
    ['a missing cookie', encode({ client_id: 'client-fixture' })],
    ['an empty cookie', encode({ ...cookies, auth_token: '' })],
    ['a cookie that is not text', encode({ ...cookies, auth_token: { a: 1 } })],
  ];

  let integration: Record<string, string>;
  let authenticate: MockInstance<SkoolProvider['authenticate']>;
  let accountId: string;
  let integrationService: Record<string, ReturnType<typeof vi.fn>>;
  let integrationManager: Record<string, ReturnType<typeof vi.fn>>;
  let controller: NoAuthIntegrationsController;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('JWT_SECRET', 'test-secret');
    accountId = 'skool-account';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        json: async () => ({
          id: accountId,
          first_name: 'First',
          last_name: 'Last',
          name: 'first-last',
          metadata: {},
        }),
      }))
    );
    vi.mocked(ioRedis.get).mockImplementation(async (key) =>
      key === 'login:state'
        ? 'verifier'
        : key === 'organization:state'
        ? organizationId
        : null
    );
    integration = {
      id: integrationId,
      internalId: 'skool-account',
      providerIdentifier: 'skool',
      name: 'Skool channel',
    };
    const skool = new SkoolProvider();
    authenticate = vi.spyOn(skool, 'authenticate');
    integrationManager = {
      getAllowedSocialsIntegrations: vi.fn().mockReturnValue(['skool']),
      getSocialIntegration: vi.fn((name: string) =>
        name === 'skool' ? skool : { identifier: name }
      ),
      isSocialIntegrationAllowed: vi.fn().mockReturnValue(true),
      isSocialIntegrationAllowedForOrg: vi.fn().mockReturnValue(true),
    };
    integrationService = {
      migrateIntegrationOnConnect: vi.fn(),
      createOrUpdateIntegration: vi.fn(async () => integration),
      getIntegrationById: vi.fn(async () => integration),
      refreshNeeded: vi.fn(),
    };
    controller = new NoAuthIntegrationsController(
      integrationManager as never,
      integrationService as never,
      { startRefreshWorkflow: vi.fn(async () => undefined) } as never,
      {
        getOrgById: vi.fn(async () => ({ id: organizationId })),
      } as never
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const connect = (code: string | undefined) =>
    controller.connectSocialMedia(
      'skool',
      { state: 'state', code, timezone: '180' } as never,
      { cookies: { connect_oauth_state: 'state' } } as never
    );
  const refresh = (value: string | undefined, jwt = refreshToken()) =>
    controller.extensionRefreshCookies({ jwt, cookies: value as string });
  const refreshToken = (payload: object = tokenPayload) =>
    AuthService.signPurposeJWT('extension_refresh', payload);
  const statusOf = (action: Promise<unknown>) =>
    action.then(
      () => 'resolved',
      (err) => (err instanceof HttpException ? err.getStatus() : err)
    );

  it.each([
    ['connect', connect],
    ['refresh', refresh],
  ])('%s stores only the cookies the provider names', async (_name, save) => {
    await save(encode({ ...cookies, id: 'other', role: 'other' }));

    const args = integrationService.createOrUpdateIntegration.mock.calls[0];
    const [token, details] = [args[8], args[15]];
    expect(JSON.parse(AuthService.fixedDecryption(details))).toEqual(cookies);
    expect(JSON.parse(AuthService.fixedDecryption(token))).toEqual(cookies);
    expect(() => AuthService.verifyJWT(details)).toThrow();
  });

  it.each(invalidCookies)('refresh refuses %s', async (_name, value) => {
    expect(await statusOf(refresh(value))).toBe(400);
    expect(authenticate).not.toHaveBeenCalled();
    expect(integrationService.refreshNeeded).not.toHaveBeenCalled();
    expect(integrationService.createOrUpdateIntegration).not.toHaveBeenCalled();
  });

  it.each(invalidCookies)(
    'connect refuses %s and keeps the connection state',
    async (_name, value) => {
      expect(await statusOf(connect(value))).toBe(400);
      expect(authenticate).not.toHaveBeenCalled();
      expect(ioRedis.del).not.toHaveBeenCalled();
      expect(
        integrationService.createOrUpdateIntegration
      ).not.toHaveBeenCalled();
    }
  );

  it('refreshes with the token returned on connect', async () => {
    const { extensionToken } = (await connect(encode(cookies))) as {
      extensionToken: string;
    };
    await expect(refresh(encode(cookies), extensionToken)).resolves.toEqual({
      success: true,
    });
  });

  it('accepts only an extension token', async () => {
    const tokens = [
      AuthService.signJWT(tokenPayload),
      AuthService.signJWT({ ...tokenPayload, purpose: 'extension_refresh' }),
      AuthService.signPurposeJWT('enterprise', tokenPayload),
      AuthService.signSessionJWT({ ...tokenPayload, id: 'user-1' }),
      'garbage',
    ];
    for (const token of tokens) {
      expect(await statusOf(refresh(encode(cookies), token))).toBe(401);
    }
    expect(integrationService.getIntegrationById).not.toHaveBeenCalled();
  });

  it('refuses a token of another provider and leaves the channel alone', async () => {
    const other = new SkoolProvider();
    const otherAuthenticate = vi.spyOn(other, 'authenticate');
    integrationManager.getSocialIntegration.mockReturnValue(other);
    integration.providerIdentifier = 'another-extension-provider';

    expect(await statusOf(refresh(encode(cookies)))).toBe(400);
    expect(otherAuthenticate).not.toHaveBeenCalled();
    expect(integrationService.refreshNeeded).not.toHaveBeenCalled();
  });

  it('asks to reconnect when the cookies belong to another account', async () => {
    accountId = 'another-account';

    await expect(refresh(encode(cookies))).resolves.toEqual({
      success: false,
      reason: 'account_mismatch',
    });
    expect(integrationService.refreshNeeded).toHaveBeenCalledWith(
      organizationId,
      integrationId
    );
    expect(integrationService.createOrUpdateIntegration).not.toHaveBeenCalled();
  });

  it('blocks unavailable extension refresh before provider authentication', async () => {
    integrationManager.isSocialIntegrationAllowed.mockReturnValue(false);

    expect(await statusOf(refresh(encode(cookies)))).toBe(403);
    expect(authenticate).not.toHaveBeenCalled();
    expect(integrationService.createOrUpdateIntegration).not.toHaveBeenCalled();
  });

  it('signs the webhook answer with the enterprise key', async () => {
    vi.mocked(ioRedis.get).mockImplementation(
      async (key) =>
        ({
          'login:state': 'verifier',
          'organization:state': organizationId,
          'webhookUrl:state': 'https://customer.example/webhook',
        }[String(key)] ?? null)
    );
    (controller as any)._organizationService.getOrgById.mockResolvedValue({
      id: organizationId,
      apiKey: 'api-key-fixture',
    });

    await connect(encode(cookies));

    const call = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => url === 'https://customer.example/webhook');
    const { params } = JSON.parse(call![1]!.body as string);
    expect(
      AuthService.verifyPurposeJWT<{ apiKey: string }>('enterprise', params)
        .apiKey
    ).toBe('api-key-fixture');
  });
});
