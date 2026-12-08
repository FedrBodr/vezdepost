import { describe, expect, it, vi } from 'vitest';
import { RefreshIntegrationService } from './refresh.integration.service';
import { BadBody, redactTokens } from './social.abstract';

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

describe('RefreshIntegrationService workflow version', () => {
  it('starts refreshTokenWorkflowV2 for a refresh-cron provider', async () => {
    const start = vi.fn().mockResolvedValue({});
    const service = new RefreshIntegrationService(
      {} as never,
      {} as never,
      { client: { getRawClient: () => ({ workflow: { start } }) } } as never
    );

    await service.startRefreshWorkflow(
      'organization-fixture',
      'integration-fixture',
      { refreshCron: true } as never
    );

    expect(start).toHaveBeenCalledWith('refreshTokenWorkflowV2', {
      workflowId: 'refresh_integration-fixture',
      args: [
        {
          integrationId: 'integration-fixture',
          organizationId: 'organization-fixture',
        },
      ],
      taskQueue: 'main',
      workflowIdConflictPolicy: 'TERMINATE_EXISTING',
    });
  });
});

describe('redactTokens', () => {
  it('keeps field names and hides JSON and form-encoded secret values', () => {
    const text = redactTokens(
      '{"access_token":"a1","refresh_token" : "r1","error":"invalid_grant"} refresh_token=r2&device_id=d1&client_secret=s1'
    );

    expect(text).toContain('"access_token":"[redacted]"');
    expect(text).toContain('"refresh_token" : "[redacted]"');
    expect(text).toContain('refresh_token=[redacted]&device_id=d1');
    expect(text).toContain('client_secret=[redacted]');
    expect(text).toContain('invalid_grant');
    expect(text).not.toMatch(/a1|r1|r2|s1/);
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

  it('logs a definitive BadBody with the HTTP status and without tokens', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { service, integrationService } = setup(
      new BadBody(
        'vk-group',
        '{"error":"invalid_grant","refresh_token":"leaked-refresh"}',
        'refresh_token=leaked-body&device_id=device-1',
        'VK oauth2/auth failed with invalid_grant refresh_token=leaked-message',
        400
      )
    );

    await expect(
      service.refresh(integration, '', { scheduled: true })
    ).resolves.toBe(false);

    expect(integrationService.refreshNeeded).toHaveBeenCalled();
    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).toContain('invalid_grant');
    expect(logged).toContain('HTTP 400');
    expect(logged).not.toContain('leaked-');
    errorLog.mockRestore();
  });

  it('stores a refreshed pair through createOrUpdateIntegration with the provider oneTimeToken flag', async () => {
    const integrationService = {
      refreshNeeded: vi.fn(),
      informAboutRefreshError: vi.fn(),
      createOrUpdateIntegration: vi.fn(),
    };
    const manager = {
      getSocialIntegration: vi.fn().mockReturnValue({
        oneTimeToken: true,
        refreshToken: vi.fn().mockResolvedValue({
          accessToken: 'new-access',
          refreshToken: 'new-refresh',
          expiresIn: 3600,
        }),
      }),
    };
    const service = new RefreshIntegrationService(
      manager as never,
      integrationService as never,
      {} as never
    );

    await service.refresh(
      {
        id: 'integration-fixture',
        organizationId: 'organization-fixture',
        providerIdentifier: 'linkedin',
        name: 'Page',
        picture: 'pic',
        internalId: 'li-1',
        rootInternalId: 'li-1',
        refreshToken: 'old-refresh',
      } as never,
      '',
      { scheduled: true }
    );

    expect(integrationService.createOrUpdateIntegration).toHaveBeenCalledWith(
      undefined,
      true,
      'organization-fixture',
      'Page',
      'pic',
      'social',
      'li-1',
      'linkedin',
      'new-access',
      'new-refresh',
      3600
    );
  });

  const networkFailures: Array<[string, () => unknown]> = [
    [
      'fetch failed (undici)',
      () =>
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('read ECONNRESET'), {
            code: 'ECONNRESET',
          }),
        }),
    ],
    [
      'axios timeout',
      () =>
        Object.assign(new Error('timeout of 10000ms exceeded'), {
          code: 'ECONNABORTED',
        }),
    ],
    [
      'AbortSignal timeout',
      () =>
        Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        }),
    ],
    [
      'nested socket error',
      () =>
        new Error('request failed', {
          cause: new Error('socket', {
            cause: Object.assign(new Error('connect'), { code: 'ETIMEDOUT' }),
          }),
        }),
    ],
  ];

  it.each(networkFailures)(
    'keeps any provider connected and rethrows a network error (%s) on the scheduled refresh',
    async (_name, makeError) => {
      const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
      const error = makeError();
      const integrationService = {
        refreshNeeded: vi.fn(),
        informAboutRefreshError: vi.fn(),
        createOrUpdateIntegration: vi.fn(),
      };
      const service = new RefreshIntegrationService(
        {
          getSocialIntegration: vi.fn().mockReturnValue({
            refreshToken: vi.fn().mockRejectedValue(error),
          }),
        } as never,
        integrationService as never,
        {} as never
      );

      await expect(
        service.refresh(
          {
            ...(integration as object),
            providerIdentifier: 'threads',
          } as never,
          '',
          { scheduled: true }
        )
      ).rejects.toBe(error);
      expect(integrationService.refreshNeeded).not.toHaveBeenCalled();
      errorLog.mockRestore();
    }
  );

  it('still treats an HTTP rejection without a network cause as definitive', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { service, integrationService } = setup(
      new BadBody('threads', '{"error":"invalid_grant"}', '{}', 'rejected', 400)
    );

    await expect(
      service.refresh(integration, '', { scheduled: true })
    ).resolves.toBe(false);
    expect(integrationService.refreshNeeded).toHaveBeenCalled();
    errorLog.mockRestore();
  });

  it('survives an error whose cause chain is cyclic', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('loop') as Error & { cause?: unknown };
    error.cause = error;
    const { service, integrationService } = setup(error);

    await expect(
      service.refresh(integration, '', { scheduled: true })
    ).resolves.toBe(false);
    expect(integrationService.refreshNeeded).toHaveBeenCalled();
    errorLog.mockRestore();
  });
});
