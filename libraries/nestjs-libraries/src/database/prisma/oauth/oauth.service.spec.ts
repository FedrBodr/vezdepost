import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateOAuthAppDto } from '@gitroom/nestjs-libraries/dtos/oauth/create-oauth-app.dto';
import { UpdateOAuthAppDto } from '@gitroom/nestjs-libraries/dtos/oauth/update-oauth-app.dto';
import { oauthAppsConfigIssues, OAuthService } from './oauth.service';

const repository = {
  createDynamicApp: vi.fn(),
  deleteStaleDynamicApps: vi.fn(),
  getAppByClientId: vi.fn(),
  findByAccessToken: vi.fn(),
  getAppByOrgId: vi.fn(),
  createApp: vi.fn(),
  updateApp: vi.fn(),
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

describe('the value of OAUTH_RESTRICT_APPS', () => {
  const outside = () => register('https://other.example.com/cb');

  beforeEach(() => env({ DCR_VERIFIED_DOMAINS: undefined }));

  it.each([undefined, '', 'false'])('%j keeps the mode off', async (value) => {
    env({ OAUTH_RESTRICT_APPS: value });
    await expect(outside()).resolves.toHaveProperty('client_id');
  });

  it.each(['true', 'TRUE', 'True', '1', '0', 'no', 'False', ' '])(
    '%j turns the mode on',
    async (value) => {
      env({ OAUTH_RESTRICT_APPS: value });
      await expect(outside()).rejects.toMatchObject({ status: 400 });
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

  it('says that the mode is on for an unknown value', () => {
    env({ OAUTH_RESTRICT_APPS: 'TRUE', DCR_VERIFIED_DOMAINS: undefined });
    expect(oauthAppsConfigIssues()).toEqual([
      expect.stringMatching(/^OAUTH_RESTRICT_APPS .*the restricted mode is on/),
    ]);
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

describe('saving the address of an app', () => {
  const create = (redirectUrl: string) =>
    service.createApp('org-1', { name: 'App', redirectUrl });
  const update = (redirectUrl: string) =>
    service.updateApp('org-1', { redirectUrl });

  beforeEach(() => {
    vi.stubEnv('JWT_SECRET', 'test');
    repository.getAppByOrgId.mockResolvedValue(null);
    repository.createApp.mockResolvedValue({ id: 'app-1' });
    repository.updateApp.mockResolvedValue({ id: 'app-1' });
  });

  it.each([
    'https://tool.example.com/cb',
    'http://localhost:3000/cb',
    'http://127.0.0.1:3000/cb',
    'http://[::1]:3000/cb',
  ])('accepts %s', async (url) => {
    await create(url);
    await update(url);
    expect(repository.createApp).toHaveBeenCalledTimes(1);
    expect(repository.updateApp).toHaveBeenCalledTimes(1);
  });

  it.each(['http://tool.example.com/cb', 'http://localhost.example.com/cb'])(
    'refuses %s in restricted mode only',
    async (url) => {
      const refusal = {
        status: 400,
        response: { error: 'invalid_redirect_uri' },
      };
      await expect(create(url)).rejects.toMatchObject(refusal);
      await expect(update(url)).rejects.toMatchObject(refusal);
      expect(repository.createApp).not.toHaveBeenCalled();
      expect(repository.updateApp).not.toHaveBeenCalled();

      env({ OAUTH_RESTRICT_APPS: undefined });
      await create(url);
      await update(url);
      expect(repository.createApp).toHaveBeenCalledTimes(1);
      expect(repository.updateApp).toHaveBeenCalledTimes(1);
    }
  );

  it('refuses an address that can not be opened', async () => {
    env({ OAUTH_RESTRICT_APPS: undefined });
    await expect(create('https://a:99999/cb')).rejects.toMatchObject({
      status: 400,
    });
    expect(repository.createApp).not.toHaveBeenCalled();
  });

  it('changes the name without the address', async () => {
    await service.updateApp('org-1', { name: 'New' });
    expect(repository.updateApp).toHaveBeenCalledWith('org-1', { name: 'New' });
  });

  it.each([CreateOAuthAppDto, UpdateOAuthAppDto])(
    'needs a full web address in %o',
    (dto) => {
      const errors = (redirectUrl: string) =>
        validateSync(plainToInstance(dto as any, { name: 'App', redirectUrl }));
      for (const url of [
        'https://tool.example.com/cb',
        'http://localhost:3000/cb',
        'http://intranet/cb',
      ]) {
        expect(errors(url), url).toEqual([]);
      }
      for (const url of [
        'tool.example.com/cb',
        'localhost:3000/cb',
        '//tool.example.com/cb',
        'ftp://tool.example.com/cb',
      ]) {
        expect(errors(url), url).toHaveLength(1);
      }
    }
  );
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
