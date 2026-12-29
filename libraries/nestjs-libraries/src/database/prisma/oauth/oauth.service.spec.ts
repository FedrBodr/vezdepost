import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { oauthAppsConfigIssues, OAuthService } from './oauth.service';

const repository = {
  createDynamicApp: vi.fn(),
  deleteStaleDynamicApps: vi.fn(),
  getAppByClientId: vi.fn(),
  findByAccessToken: vi.fn(),
};
const service = new OAuthService(repository as any);

const register = (...redirect_uris: string[]) =>
  service.registerDynamicClient({ redirect_uris });

const authorize = (redirectUri: string) =>
  service.validateAuthorizationRequest('pcd_1', { redirectUri });

const env = (values: Record<string, string | undefined>) =>
  Object.entries(values).forEach(([name, value]) => vi.stubEnv(name, value));

beforeEach(() => {
  vi.resetAllMocks();
  repository.createDynamicApp.mockImplementation(async (data) => ({
    ...data,
    createdAt: new Date(),
  }));
  repository.deleteStaleDynamicApps.mockResolvedValue({ count: 0 });
  env({
    OAUTH_RESTRICT_APPS: 'true',
    DCR_VERIFIED_DOMAINS: 'claude.ai, www.cursor.com',
    DCR_VERIFIED_SCHEMES: 'cursor',
    OAUTH_TRUSTED_CLIENT_IDS: undefined,
    OPENAI_OAUTH_CLIENT_ID: undefined,
    MCP_SELF_HOSTED_RELAY: undefined,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('registering a client in restricted mode', () => {
  it.each([
    'https://claude.ai/api/mcp/auth_callback',
    'https://CLAUDE.ai/cb',
    'https://claude.ai:8443/cb',
    'https://sub.claude.ai/cb',
    'cursor://a/cb',
    'CURSOR://a/cb',
    'http://localhost:1/cb',
    'http://127.0.0.1/cb',
    'http://[::1]/cb',
    'http://127.1/cb',
  ])('accepts %s', async (uri) => {
    await expect(register(uri)).resolves.toMatchObject({
      redirect_uris: [uri],
    });
  });

  it('accepts the three Cursor callbacks in one request', async () => {
    const uris = [
      'https://www.cursor.com/agents/mcp/oauth/callback',
      'http://localhost:8787/callback',
      'cursor://anysphere.cursor-mcp/oauth/callback',
    ];
    await expect(register(...uris)).resolves.toMatchObject({
      redirect_uris: uris,
    });
  });

  it('rejects the whole request for one callback outside the list', async () => {
    await expect(
      register('https://claude.ai/cb', 'https://example.com/cb')
    ).rejects.toMatchObject({
      status: 400,
      response: { error: 'invalid_redirect_uri' },
    });
    expect(repository.createDynamicApp).not.toHaveBeenCalled();
  });

  it.each([undefined, '', ' , ', 'https://example.com', '*.example.com'])(
    'accepts no web callback with the domain list %j',
    async (value) => {
      env({ DCR_VERIFIED_DOMAINS: value });
      await expect(register('https://example.com/cb')).rejects.toMatchObject({
        status: 400,
      });
    }
  );

  it('keeps the valid domains of a list with a malformed entry', async () => {
    env({ DCR_VERIFIED_DOMAINS: 'https://example.com, claude.ai' });
    await expect(register('https://claude.ai/cb')).resolves.toBeTruthy();
  });

  it.each([undefined, '', 'cursor:'])(
    'accepts no private-use scheme with the scheme list %j',
    async (value) => {
      env({ DCR_VERIFIED_SCHEMES: value });
      await expect(register('cursor://a/cb')).rejects.toMatchObject({
        status: 400,
      });
    }
  );
});

describe('registering a client by default', () => {
  beforeEach(() => env({ OAUTH_RESTRICT_APPS: undefined }));

  it('accepts any callback while no domain is listed', async () => {
    env({ DCR_VERIFIED_DOMAINS: undefined });
    await expect(register('https://example.com/cb')).resolves.toBeTruthy();
    await expect(register('other://a/cb')).resolves.toBeTruthy();
  });

  it('checks only web callbacks against the listed domains', async () => {
    await expect(register('https://example.com/cb')).rejects.toMatchObject({
      status: 400,
    });
    await expect(register('other://a/cb')).resolves.toBeTruthy();
  });

  it('still treats a malformed domain list as a list', async () => {
    env({ DCR_VERIFIED_DOMAINS: 'https://example.com' });
    await expect(register('https://example.com/cb')).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('authorizing a registered client', () => {
  beforeEach(() =>
    repository.getAppByClientId.mockResolvedValue({
      clientId: 'pcd_1',
      dynamic: true,
      tokenEndpointAuthMethod: 'client_secret_post',
      redirectUris:
        '["https://claude.ai/cb","https://old.example.com/cb","other://a/cb"]',
    })
  );

  it('checks only the requested callback', async () => {
    await expect(authorize('https://claude.ai/cb')).resolves.toBeTruthy();
    await expect(authorize('https://old.example.com/cb')).rejects.toMatchObject(
      { status: 400 }
    );
    await expect(authorize('other://a/cb')).rejects.toMatchObject({
      status: 400,
    });
  });

  it('does not check callbacks again by default', async () => {
    env({ OAUTH_RESTRICT_APPS: undefined });
    await expect(authorize('https://old.example.com/cb')).resolves.toBeTruthy();
  });

  it('does not apply the lists to apps created in the settings', async () => {
    env({ DCR_VERIFIED_DOMAINS: undefined, DCR_VERIFIED_SCHEMES: undefined });
    repository.getAppByClientId.mockResolvedValue({
      clientId: 'pca_1',
      dynamic: false,
      redirectUrl: 'https://chatgpt.com/cb',
    });
    await expect(
      service.validateAuthorizationRequest('pca_1')
    ).resolves.toBeTruthy();
  });

  it('keeps issued tokens working', async () => {
    repository.findByAccessToken.mockResolvedValue({ id: 'auth-1' });
    await expect(service.getOrgByOAuthToken('pos_x')).resolves.toEqual({
      id: 'auth-1',
    });
  });
});

describe('oauthAppsConfigIssues', () => {
  it('is empty for a valid configuration', () => {
    expect(oauthAppsConfigIssues()).toEqual([]);
  });

  it.each([
    ['DCR_VERIFIED_DOMAINS', 'claude.ai,https://x.ru'],
    ['DCR_VERIFIED_SCHEMES', 'cursor:'],
    ['OAUTH_RESTRICT_APPS', '1'],
    ['OAUTH_RESTRICT_APPS', 'True'],
  ])('names %s when it is %j', (name, value) => {
    env({ [name]: value });
    expect(oauthAppsConfigIssues().join('\n')).toContain(name);
  });

  it('reports open registration without the mode and the domains', () => {
    env({ OAUTH_RESTRICT_APPS: undefined, DCR_VERIFIED_DOMAINS: undefined });
    expect(oauthAppsConfigIssues()).toEqual([
      expect.stringContaining('registration of external apps is open'),
    ]);
  });
});
