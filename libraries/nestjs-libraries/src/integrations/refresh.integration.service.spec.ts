import { describe, expect, it, vi } from 'vitest';
import { RefreshIntegrationService } from './refresh.integration.service';
import { BadBody } from './social.abstract';
import { MemoryKeyValueStore } from './social/telegram.kv.store';

describe('RefreshIntegrationService workflow startup', () => {
  it('rejects when a refresh-cron provider has no raw Temporal client', async () => {
    const getRawClient = vi.fn().mockReturnValue(undefined);
    const service = new RefreshIntegrationService(
      {} as never,
      {} as never,
      { client: { getRawClient } } as never
    );

    await expect(
      service.startRefreshWorkflow(
        'organization-fixture',
        'integration-fixture',
        {
          refreshCron: true,
        } as never
      )
    ).rejects.toThrow('Temporal client is unavailable');
    expect(getRawClient).toHaveBeenCalledOnce();
  });

  it('keeps refresh-cron-disabled providers as a harmless no-op', async () => {
    const getRawClient = vi.fn();
    const service = new RefreshIntegrationService(
      {} as never,
      {} as never,
      { client: { getRawClient } } as never
    );

    await expect(
      service.startRefreshWorkflow(
        'organization-fixture',
        'integration-fixture',
        {
          refreshCron: false,
        } as never
      )
    ).resolves.toBe(false);
    expect(getRawClient).not.toHaveBeenCalled();
  });
});

describe('RefreshIntegrationService token refresh failures', () => {
  const integration = {
    id: 'integration-fixture',
    organizationId: 'organization-fixture',
    providerIdentifier: 'vk-group',
    refreshToken: 'refresh-secret&&&&device-1',
    internalId: 'group-1',
    rootInternalId: 'vk-group-oauth:1',
  } as never;

  const setup = (error: unknown) => {
    const integrationService = {
      getIntegrationById: vi.fn().mockResolvedValue(null),
      refreshNeeded: vi.fn(),
      informAboutRefreshError: vi.fn(),
      disconnectChannel: vi.fn(),
      createOrUpdateIntegration: vi.fn(),
    };
    const manager = {
      getSocialIntegration: vi.fn().mockReturnValue({
        refreshToken: vi.fn().mockRejectedValue(error),
      }),
    };
    const service = new RefreshIntegrationService(
      manager as never,
      integrationService as never,
      {} as never
    );
    return { service, integrationService };
  };

  const transient = Object.assign(
    new Error('VK ID refresh failed: fetch failed'),
    {
      transient: true,
    }
  );

  it('keeps the channel connected and rethrows a transient failure on the scheduled refresh', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { service, integrationService } = setup(transient);

    await expect(
      service.refresh(integration, '', { scheduled: true })
    ).rejects.toBe(transient);

    expect(integrationService.refreshNeeded).not.toHaveBeenCalled();
    expect(integrationService.disconnectChannel).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalled();
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('refresh-secret');
    errorLog.mockRestore();
  });

  it('still marks the channel for reconnect on a transient failure outside the scheduled refresh', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { service, integrationService } = setup(transient);

    await expect(service.refresh(integration)).resolves.toBe(false);

    expect(integrationService.refreshNeeded).toHaveBeenCalledWith(
      'organization-fixture',
      'integration-fixture'
    );
    // one notification with the cause; disconnectChannel would send a second
    expect(integrationService.informAboutRefreshError).toHaveBeenCalled();
    expect(integrationService.disconnectChannel).not.toHaveBeenCalled();
    errorLog.mockRestore();
  });

  it('marks the channel for reconnect and logs the reason when the refresh token is rejected', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { service, integrationService } = setup(
      new Error('VK oauth2/auth failed with invalid_grant')
    );

    await expect(
      service.refresh(integration, '', { scheduled: true })
    ).resolves.toBe(false);

    expect(integrationService.refreshNeeded).toHaveBeenCalled();
    expect(integrationService.informAboutRefreshError).toHaveBeenCalled();
    expect(integrationService.disconnectChannel).not.toHaveBeenCalled();
    expect(JSON.stringify(errorLog.mock.calls)).toContain('invalid_grant');
    errorLog.mockRestore();
  });
});

describe('RefreshIntegrationService refresh from the latest stored tokens', () => {
  const snapshot = {
    id: 'integration-fixture',
    organizationId: 'organization-fixture',
    providerIdentifier: 'vk-group',
    token: 'old-access',
    refreshToken: 'spent-refresh&&&&device-1',
    internalId: '-123',
    rootInternalId: '-123',
  };

  const setup = (latest: Record<string, unknown> | null) => {
    const providerRefresh = vi.fn().mockResolvedValue({
      id: '-123',
      name: 'Group',
      accessToken: 'refreshed-access',
      refreshToken: 'refreshed-refresh&&&&device-1',
      expiresIn: 3000,
      picture: '',
      username: 'group',
    });
    const integrationService = {
      getIntegrationById: vi.fn().mockResolvedValue(latest),
      refreshNeeded: vi.fn(),
      informAboutRefreshError: vi.fn(),
      createOrUpdateIntegration: vi.fn(),
    };
    const manager = {
      getSocialIntegration: vi
        .fn()
        .mockReturnValue({ refreshToken: providerRefresh }),
    };
    const service = new RefreshIntegrationService(
      manager as never,
      integrationService as never,
      {} as never
    );
    return { service, integrationService, providerRefresh };
  };

  it('returns the pair another refresh already stored instead of spending the stale refresh token', async () => {
    const tokenExpiration = new Date(Date.now() + 40 * 60 * 1000);
    const { service, integrationService, providerRefresh } = setup({
      ...snapshot,
      name: 'Group',
      picture: 'https://example.test/p.png',
      profile: 'group',
      token: 'rotated-access',
      refreshToken: 'rotated-refresh&&&&device-1',
      tokenExpiration,
      refreshNeeded: false,
      deletedAt: null,
    });

    const result = await service.refreshFromLatest(snapshot as never, 'cause');

    expect(integrationService.getIntegrationById).toHaveBeenCalledWith(
      'organization-fixture',
      'integration-fixture'
    );
    expect(providerRefresh).not.toHaveBeenCalled();
    expect(integrationService.refreshNeeded).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      accessToken: 'rotated-access',
      refreshToken: 'rotated-refresh&&&&device-1',
      id: '-123',
    });
    expect((result as { expiresIn: number }).expiresIn).toBeGreaterThan(2300);
  });

  it('refreshes with the stored refresh token when nothing rotated it', async () => {
    const { service, providerRefresh, integrationService } = setup({
      ...snapshot,
      refreshToken: 'current-refresh&&&&device-1',
      tokenExpiration: new Date(Date.now() + 40 * 60 * 1000),
      refreshNeeded: false,
      deletedAt: null,
    });

    await expect(
      service.refreshFromLatest(snapshot as never, 'cause')
    ).resolves.toMatchObject({ accessToken: 'refreshed-access' });

    expect(providerRefresh).toHaveBeenCalledWith('current-refresh&&&&device-1');
    expect(integrationService.createOrUpdateIntegration).toHaveBeenCalled();
  });

  it('refreshes when the stored access token is newer but already due for refresh', async () => {
    const { service, providerRefresh } = setup({
      ...snapshot,
      token: 'rotated-access',
      refreshToken: 'rotated-refresh&&&&device-1',
      tokenExpiration: new Date(Date.now() - 1000),
      refreshNeeded: false,
      deletedAt: null,
    });

    await service.refreshFromLatest(snapshot as never);

    expect(providerRefresh).toHaveBeenCalledWith('rotated-refresh&&&&device-1');
  });

  it('does not refresh or notify again a channel that is already disconnected', async () => {
    const { service, providerRefresh, integrationService } = setup({
      ...snapshot,
      refreshNeeded: true,
      deletedAt: null,
    });

    await expect(service.refreshFromLatest(snapshot as never)).resolves.toBe(
      false
    );
    expect(providerRefresh).not.toHaveBeenCalled();
    expect(integrationService.informAboutRefreshError).not.toHaveBeenCalled();
  });

  it('starts the v2 refresh workflow', async () => {
    const start = vi.fn().mockResolvedValue(undefined);
    const service = new RefreshIntegrationService(
      {} as never,
      {} as never,
      {
        client: { getRawClient: () => ({ workflow: { start } }) },
      } as never
    );

    await service.startRefreshWorkflow('org-1', 'int-1', {
      refreshCron: true,
    } as never);

    expect(start).toHaveBeenCalledWith(
      'refreshTokenWorkflowV2',
      expect.objectContaining({
        workflowId: 'refresh_int-1',
        args: [{ integrationId: 'int-1', organizationId: 'org-1' }],
      })
    );
  });
});

describe('RefreshIntegrationService concurrent refreshes', () => {
  // A stored row that createOrUpdateIntegration really updates, like the DB
  const setup = () => {
    let row: Record<string, any> = {
      id: 'integration-fixture',
      organizationId: 'organization-fixture',
      providerIdentifier: 'vk-group',
      name: 'Group',
      internalId: '-123',
      rootInternalId: '-123',
      token: 'access-1',
      refreshToken: 'refresh-1&&&&device-1',
      tokenExpiration: new Date(Date.now() - 1000),
      refreshNeeded: false,
      deletedAt: null,
    };
    const spent = new Set<string>();
    let release!: () => void;
    const vkIdAnswered = new Promise<void>((r) => (release = r));
    const providerRefresh = vi.fn(async (refreshToken: string) => {
      // the first request is slow, so the second one arrives meanwhile
      if (providerRefresh.mock.calls.length === 1) {
        await vkIdAnswered;
      }
      if (spent.has(refreshToken)) {
        throw new BadBody(
          'vk',
          '{"error":"invalid_grant"}',
          {} as BodyInit,
          'VK oauth2/auth failed with invalid_grant'
        );
      }
      spent.add(refreshToken);
      const n = spent.size + 1;
      return {
        id: '-123',
        name: 'Group',
        accessToken: `access-${n}`,
        refreshToken: `refresh-${n}&&&&device-1`,
        expiresIn: 3000,
        picture: '',
        username: 'group',
      };
    });
    const integrationService = {
      getIntegrationById: vi.fn(async () => ({ ...row })),
      createOrUpdateIntegration: vi.fn(
        async (...args: any[]) =>
          (row = {
            ...row,
            token: args[8],
            refreshToken: args[9],
            tokenExpiration: new Date(Date.now() + args[10] * 1000),
            refreshNeeded: false,
          })
      ),
      refreshNeeded: vi.fn(async () => (row = { ...row, refreshNeeded: true })),
      informAboutRefreshError: vi.fn(),
    };
    const service = new RefreshIntegrationService(
      {
        getSocialIntegration: () => ({ refreshToken: providerRefresh }),
      } as never,
      integrationService as never,
      {} as never
    );
    service.lockStore = new MemoryKeyValueStore();
    service.sleep = () => new Promise((r) => setTimeout(r, 1));
    return {
      service,
      integrationService,
      providerRefresh,
      release,
      snapshot: () => ({ ...row }) as never,
    };
  };

  it('lets a scheduled and a post refresh of the same token run one at a time, without invalid_grant', async () => {
    const { service, integrationService, providerRefresh, release, snapshot } =
      setup();
    const scheduledCopy = snapshot();
    const postCopy = snapshot();

    const scheduled = service.refresh(scheduledCopy, '', { scheduled: true });
    const post = service.refreshFromLatest(postCopy, 'VK error 5');
    await new Promise((r) => setTimeout(r, 20));
    release();

    const [first, second] = await Promise.all([scheduled, post]);

    expect(providerRefresh).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ accessToken: 'access-2' });
    expect(second).toMatchObject({ accessToken: 'access-2' });
    expect(integrationService.refreshNeeded).not.toHaveBeenCalled();
    expect(integrationService.informAboutRefreshError).not.toHaveBeenCalled();
  });

  it('keeps the channel when the token was rotated outside the lock while the request ran', async () => {
    const { service, integrationService, providerRefresh, release, snapshot } =
      setup();
    const copy = snapshot();
    // a reconnect stores a new pair and spends the old refresh token
    providerRefresh.mockImplementationOnce(async () => {
      await integrationService.createOrUpdateIntegration(
        ...Array(8).fill(undefined),
        'access-reconnected',
        'refresh-reconnected&&&&device-1',
        3000
      );
      throw new BadBody(
        'vk',
        '{"error":"invalid_grant"}',
        {} as BodyInit,
        'VK oauth2/auth failed with invalid_grant'
      );
    });
    release();

    await expect(service.refresh(copy)).resolves.toMatchObject({
      accessToken: 'access-reconnected',
    });
    expect(integrationService.refreshNeeded).not.toHaveBeenCalled();
  });
});

describe('RefreshIntegrationService failure log', () => {
  it('never logs token values from a definitive provider rejection', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const integrationService = {
      getIntegrationById: vi.fn().mockResolvedValue(null),
      refreshNeeded: vi.fn(),
      informAboutRefreshError: vi.fn(),
    };
    const service = new RefreshIntegrationService(
      {
        getSocialIntegration: () => ({
          refreshToken: vi
            .fn()
            .mockRejectedValue(
              new BadBody(
                'vk',
                '{"error":"invalid_grant","access_token":"leak-a","refresh_token":"leak-r"} refresh_token=leak-f',
                {} as BodyInit,
                'VK oauth2/auth failed with invalid_grant',
                400
              )
            ),
        }),
      } as never,
      integrationService as never,
      {} as never
    );
    service.lockStore = new MemoryKeyValueStore();

    await service.refresh({
      id: 'integration-fixture',
      organizationId: 'organization-fixture',
      providerIdentifier: 'vk',
      refreshToken: 'refresh-secret&&&&device-1',
    } as never);

    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).toContain('HTTP 400');
    expect(logged).toContain('invalid_grant');
    expect(logged).not.toMatch(/leak-|refresh-secret/);
    expect(integrationService.refreshNeeded).toHaveBeenCalled();
    errorLog.mockRestore();
  });
});
