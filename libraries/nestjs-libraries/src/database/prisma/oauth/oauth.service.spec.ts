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
    repository.findByAccessToken.mockResolvedValue({
      id: 'auth-1',
      organizationId: 'org-1',
      organization: { id: 'org-1', deletedAt: null },
      user: {
        id: 'user-1',
        deletedAt: null,
        organizations: [{ organizationId: 'org-1' }],
      },
    });
    await expect(service.getOrgByOAuthToken('pos_x')).resolves.toMatchObject({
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

describe('apps created in the settings', () => {
  const app = { clientId: 'pca_a', dynamic: false, organizationId: 'org-1' };

  it('connect only their own organization in restricted mode', () => {
    expect(service.allowsOrganization(app, 'org-1')).toBe(true);
    expect(service.allowsOrganization(app, 'org-2')).toBe(false);
    expect(
      service.allowsOrganization({ ...app, organizationId: null }, 'org-1')
    ).toBe(false);
    expect(
      service.allowsOrganization(
        { ...app, clientId: '', organizationId: null },
        'org-1'
      )
    ).toBe(false);
  });

  it('connect any organization when trusted', () => {
    env({ OAUTH_TRUSTED_CLIENT_IDS: ' pca_A , pca_b ' });
    expect(service.allowsOrganization(app, 'org-2')).toBe(false);
    env({ OAUTH_TRUSTED_CLIENT_IDS: ' pca_a , pca_b ' });
    expect(service.allowsOrganization(app, 'org-2')).toBe(true);
    env({
      OAUTH_TRUSTED_CLIENT_IDS: undefined,
      OPENAI_OAUTH_CLIENT_ID: 'pca_a',
    });
    expect(service.allowsOrganization(app, 'org-2')).toBe(true);
  });

  it('do not limit self-registered clients or the default mode', () => {
    const dynamic = { clientId: 'pcd_1', dynamic: true, organizationId: null };
    expect(service.allowsOrganization(dynamic, 'org-2')).toBe(true);
    env({ OAUTH_RESTRICT_APPS: undefined });
    expect(service.allowsOrganization(app, 'org-2')).toBe(true);
  });

  it('connect a self-hosted instance only when trusted', () => {
    env({ MCP_SELF_HOSTED_RELAY: 'true' });
    const options = { resource: 'https://app.example.com/mcp-oauth' };
    expect(() => service.validateSelfHostedRequest(app, options)).toThrow();
    expect(() =>
      service.validateSelfHostedRequest(
        { clientId: 'pcd_1', dynamic: true },
        options
      )
    ).not.toThrow();
    env({ OAUTH_TRUSTED_CLIENT_IDS: 'pca_a' });
    expect(() => service.validateSelfHostedRequest(app, options)).not.toThrow();
  });
});

describe('describeApp', () => {
  const describeDynamic = (redirectUri: string) =>
    service.describeApp(
      {
        clientId: 'pcd_1',
        dynamic: true,
        redirectUrl: 'https://first.example.com/cb',
      },
      redirectUri
    );
  const describeStatic = (redirectUrl: string) =>
    service.describeApp({ clientId: 'pca_1', dynamic: false, redirectUrl });

  it.each([
    ['https://claude.ai/cb', 'web', 'claude.ai'],
    ['https://b\u00fccher.example/cb', 'web', 'xn--bcher-kva.example'],
    ['http://localhost:1/cb', 'device', ''],
    ['http://[::1]:1/cb', 'device', ''],
    ['cursor://a/cb', 'device', ''],
  ])('describes the requested callback %s', (uri, kind, host) => {
    expect(describeDynamic(uri)).toEqual({ kind, host });
  });

  it.each([
    ['https://chatgpt.com/cb', 'chatgpt.com'],
    ['http://127.0.0.1:1/cb', '127.0.0.1'],
    ['example.com/cb', 'example.com/cb'],
    ['example.com:8080/cb', 'example.com:8080/cb'],
  ])('describes an app of the organization at %s', (url, host) => {
    expect(describeStatic(url)).toEqual({ kind: 'organization', host });
  });

  it('marks a trusted app', () => {
    env({ OAUTH_TRUSTED_CLIENT_IDS: 'pca_1' });
    expect(describeStatic('https://chatgpt.com/cb')).toEqual({
      kind: 'trusted',
      host: 'chatgpt.com',
    });
  });
});
