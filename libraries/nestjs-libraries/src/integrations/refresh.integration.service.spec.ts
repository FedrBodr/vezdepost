import { describe, expect, it, vi } from 'vitest';
import { RefreshIntegrationService } from './refresh.integration.service';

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
