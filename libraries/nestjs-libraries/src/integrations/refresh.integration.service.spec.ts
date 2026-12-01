import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RefreshIntegrationService,
  RefreshLockBusy,
} from './refresh.integration.service';
import { BadBody } from './social.abstract';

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
// Redis lock semantics the service relies on: SET NX PX and the two
// owner-checked scripts (renew, delete)
class MemoryLockStore {
  readonly values = new Map<string, { value: string; expiresAt: number }>();
  unavailable = false;

  private live(key: string) {
    const entry = this.values.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      this.values.delete(key);
      return undefined;
    }
    return entry;
  }

  async set(key: string, value: string, ...args: Array<string | number>) {
    if (this.unavailable) {
      return new Promise(() => {}); // a queued command that never answers
    }
    if (args.includes('NX') && this.live(key)) {
      return null;
    }
    const ttl = Number(args[args.indexOf('PX') + 1]);
    this.values.set(key, { value, expiresAt: Date.now() + ttl });
    return 'OK';
  }

  async eval(script: string, _keys: number, ...args: Array<string | number>) {
    const [key, owner, ttl] = args.map(String);
    const entry = this.live(key);
    if (!entry || entry.value !== owner) {
      return 0;
    }
    if (script.includes('pexpire')) {
      entry.expiresAt = Date.now() + Number(ttl);
    } else {
      this.values.delete(key);
    }
    return 1;
  }
}

type Row = Record<string, any>;

// The integration row with the conditional writes the repository performs
const setupStore = (initial: Row) => {
  let row: Row = { ...initial };
  const integrationService = {
    getIntegrationById: vi.fn(async () => (row ? { ...row } : null)),
    saveRefreshedTokens: vi.fn(
      async (
        _org: string,
        _id: string,
        previous: string | null,
        token: string,
        refreshToken: string,
        expiresIn?: number
      ) => {
        if (!row || row.deletedAt || row.refreshToken !== previous) {
          return false;
        }
        row = {
          ...row,
          token,
          refreshToken: refreshToken || row.refreshToken,
          tokenExpiration: new Date(Date.now() + (expiresIn || 0) * 1000),
          refreshNeeded: false,
          inBetweenSteps: false,
        };
        return true;
      }
    ),
    refreshNeededIfRefreshToken: vi.fn(
      async (_org: string, _id: string, refreshToken: string | null) => {
        if (!row || row.refreshToken !== refreshToken) {
          return false;
        }
        row = { ...row, refreshNeeded: true };
        return true;
      }
    ),
    informAboutRefreshError: vi.fn(),
    createOrUpdateIntegration: vi.fn(),
  };
  return {
    integrationService,
    get row() {
      return row;
    },
    set row(value: Row) {
      row = value;
    },
  };
};

const baseRow = (): Row => ({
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
  inBetweenSteps: false,
  deletedAt: null,
});

const pair = (n: number) => ({
  id: '-123',
  name: 'Group',
  accessToken: `access-${n}`,
  refreshToken: `refresh-${n}&&&&device-1`,
  expiresIn: 3000,
  picture: '',
  username: 'group',
});

const invalidGrant = () =>
  new BadBody(
    'vk',
    '{"error":"invalid_grant"}',
    {} as BodyInit,
    'VK oauth2/auth failed with invalid_grant',
    400
  );

const createService = (
  store: ReturnType<typeof setupStore>,
  providerRefresh: ReturnType<typeof vi.fn>
) => {
  const service = new RefreshIntegrationService(
    {
      getSocialIntegration: () => ({ refreshToken: providerRefresh }),
    } as never,
    store.integrationService as never,
    {} as never
  );
  const lockStore = new MemoryLockStore();
  service.lockStore = lockStore;
  service.sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return { service, lockStore };
};

describe('RefreshIntegrationService token refresh', () => {
  let errorLog: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const transient = Object.assign(
    new Error('VK ID refresh failed: fetch failed'),
    { transient: true }
  );

  it('saves the new pair over the one it refreshed and releases the lock', async () => {
    const store = setupStore(baseRow());
    const providerRefresh = vi.fn().mockResolvedValue(pair(2));
    const { service, lockStore } = createService(store, providerRefresh);

    await expect(service.refresh(store.row as never)).resolves.toMatchObject({
      accessToken: 'access-2',
    });

    expect(providerRefresh).toHaveBeenCalledWith('refresh-1&&&&device-1');
    expect(store.row).toMatchObject({
      token: 'access-2',
      refreshToken: 'refresh-2&&&&device-1',
      refreshNeeded: false,
    });
    expect(
      store.integrationService.createOrUpdateIntegration
    ).not.toHaveBeenCalled();
    expect(lockStore.values.size).toBe(0);
  });

  it('keeps the channel connected and rethrows a transient failure on the scheduled refresh', async () => {
    const store = setupStore(baseRow());
    const { service } = createService(
      store,
      vi.fn().mockRejectedValue(transient)
    );

    await expect(
      service.refresh(store.row as never, '', { scheduled: true })
    ).rejects.toBe(transient);

    expect(store.row.refreshNeeded).toBe(false);
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('refresh-1');
  });

  it('still marks the channel for reconnect on a transient failure outside the scheduled refresh', async () => {
    const store = setupStore(baseRow());
    const { service } = createService(
      store,
      vi.fn().mockRejectedValue(transient)
    );

    await expect(service.refresh(store.row as never)).resolves.toBe(false);

    expect(store.row.refreshNeeded).toBe(true);
    expect(
      store.integrationService.informAboutRefreshError
    ).toHaveBeenCalledTimes(1);
  });

  it('marks the channel for reconnect and logs the reason when the refresh token is rejected', async () => {
    const store = setupStore(baseRow());
    const { service } = createService(
      store,
      vi.fn().mockRejectedValue(invalidGrant())
    );

    await expect(
      service.refresh(store.row as never, '', { scheduled: true })
    ).resolves.toBe(false);

    expect(store.row.refreshNeeded).toBe(true);
    expect(store.integrationService.informAboutRefreshError).toHaveBeenCalled();
    expect(JSON.stringify(errorLog.mock.calls)).toContain('invalid_grant');
  });

  it('retries a disconnected channel when asked to (manual refresh)', async () => {
    const store = setupStore({ ...baseRow(), refreshNeeded: true });
    const providerRefresh = vi.fn().mockResolvedValue(pair(2));
    const { service } = createService(store, providerRefresh);

    await expect(service.refresh(store.row as never)).resolves.toMatchObject({
      accessToken: 'access-2',
    });
    expect(store.row.refreshNeeded).toBe(false);
  });

  it('never refreshes or restores a channel deleted while it waited', async () => {
    const store = setupStore(baseRow());
    const caller = { ...store.row };
    store.row = { ...store.row, deletedAt: new Date() };
    const providerRefresh = vi.fn().mockResolvedValue(pair(2));
    const { service } = createService(store, providerRefresh);

    await expect(service.refresh(caller as never)).resolves.toBe(false);

    expect(providerRefresh).not.toHaveBeenCalled();
    expect(store.row.deletedAt).toBeInstanceOf(Date);
    expect(store.row.token).toBe('access-1');
  });

  it('does not save over a channel deleted during the provider request', async () => {
    const store = setupStore(baseRow());
    const providerRefresh = vi.fn(async () => {
      store.row = { ...store.row, deletedAt: new Date() };
      return pair(2);
    });
    const { service } = createService(store, providerRefresh);

    await expect(service.refresh(store.row as never)).resolves.toBe(false);
    expect(store.row).toMatchObject({ token: 'access-1' });
    expect(store.row.deletedAt).toBeInstanceOf(Date);
  });

  it('does not refresh and notify again a channel another refresh disconnected meanwhile', async () => {
    const store = setupStore(baseRow());
    const caller = { ...store.row };
    store.row = { ...store.row, refreshNeeded: true };
    const providerRefresh = vi.fn();
    const { service } = createService(store, providerRefresh);

    await expect(service.refresh(caller as never)).resolves.toBe(false);
    expect(providerRefresh).not.toHaveBeenCalled();
    expect(
      store.integrationService.informAboutRefreshError
    ).not.toHaveBeenCalled();
  });

  it('lets a scheduled and a post refresh of the same token run one at a time, without invalid_grant', async () => {
    const store = setupStore(baseRow());
    const spent = new Set<string>();
    let release!: () => void;
    const vkIdAnswered = new Promise<void>((r) => (release = r));
    const providerRefresh = vi.fn(async (refreshToken: string) => {
      if (providerRefresh.mock.calls.length === 1) {
        await vkIdAnswered;
      }
      if (spent.has(refreshToken)) {
        throw invalidGrant();
      }
      spent.add(refreshToken);
      return pair(spent.size + 1);
    });
    const { service } = createService(store, providerRefresh);
    const scheduledCopy = { ...store.row };
    const postCopy = { ...store.row };

    const scheduled = service.refresh(scheduledCopy as never, '', {
      scheduled: true,
    });
    const post = service.refreshFromLatest(postCopy as never, 'VK error 5');
    await vi.advanceTimersByTimeAsync(3000);
    release();

    const [first, second] = await Promise.all([scheduled, post]);

    expect(providerRefresh).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ accessToken: 'access-2' });
    expect(second).toMatchObject({ accessToken: 'access-2' });
    expect(store.row.refreshNeeded).toBe(false);
    expect(
      store.integrationService.informAboutRefreshError
    ).not.toHaveBeenCalled();
  });

  it('keeps the lock while a provider request runs longer than the lock TTL', async () => {
    const store = setupStore(baseRow());
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const providerRefresh = vi
      .fn()
      .mockImplementationOnce(async () => {
        await slow;
        return pair(2);
      })
      .mockRejectedValue(invalidGrant());
    const { service } = createService(store, providerRefresh);

    const first = service.refresh({ ...store.row } as never);
    await vi.advanceTimersByTimeAsync(100);
    const second = service.refresh({ ...store.row } as never);
    // 3 minutes: far past the 60 s TTL, renewed every 20 s
    await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    expect(providerRefresh).toHaveBeenCalledTimes(1);
    release();

    await expect(first).resolves.toMatchObject({ accessToken: 'access-2' });
    await expect(second).resolves.toMatchObject({ accessToken: 'access-2' });
    expect(providerRefresh).toHaveBeenCalledTimes(1);
    expect(store.row.refreshNeeded).toBe(false);
  });

  it('does not go to the provider with the same token when the lock wait runs out', async () => {
    const store = setupStore(baseRow());
    const providerRefresh = vi.fn();
    const { service, lockStore } = createService(store, providerRefresh);
    // a holder that keeps the lock for longer than the whole wait
    await lockStore.set(
      'integration:refresh-lock:integration-fixture',
      'other-worker',
      'PX',
      60 * 60 * 1000,
      'NX'
    );

    const result = service.refresh({ ...store.row } as never);
    const outcome = expect(result).rejects.toBeInstanceOf(RefreshLockBusy);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 2000);
    await outcome;
    expect(providerRefresh).not.toHaveBeenCalled();
    expect(store.row.refreshNeeded).toBe(false);
    expect(
      lockStore.values.get('integration:refresh-lock:integration-fixture')
        ?.value
    ).toBe('other-worker');
  });

  it('does not hang when Redis does not answer, and still refreshes', async () => {
    const store = setupStore(baseRow());
    const providerRefresh = vi.fn().mockResolvedValue(pair(2));
    const { service, lockStore } = createService(store, providerRefresh);
    lockStore.unavailable = true;

    const result = service.refresh({ ...store.row } as never);
    await vi.advanceTimersByTimeAsync(2500);

    await expect(result).resolves.toMatchObject({ accessToken: 'access-2' });
  });

  it('keeps the channel when a reconnect replaced the token during the request', async () => {
    const store = setupStore(baseRow());
    const providerRefresh = vi.fn(async () => {
      store.row = {
        ...store.row,
        token: 'access-reconnected',
        refreshToken: 'refresh-reconnected&&&&device-1',
        tokenExpiration: new Date(Date.now() + 50 * 60 * 1000),
      };
      throw invalidGrant();
    });
    const { service } = createService(store, providerRefresh);

    await expect(
      service.refresh({ ...baseRow() } as never)
    ).resolves.toMatchObject({
      accessToken: 'access-reconnected',
    });
    expect(store.row.refreshNeeded).toBe(false);
    expect(
      store.integrationService.informAboutRefreshError
    ).not.toHaveBeenCalled();
  });

  it('never logs token values from a definitive provider rejection', async () => {
    const store = setupStore(baseRow());
    const { service } = createService(
      store,
      vi
        .fn()
        .mockRejectedValue(
          new BadBody(
            'vk',
            '{"error":"invalid_grant","access_token":"leak-a","refresh_token":"leak-r"} refresh_token=leak-f',
            {} as BodyInit,
            'VK oauth2/auth failed with invalid_grant',
            400
          )
        )
    );

    await service.refresh({ ...store.row } as never);

    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).toContain('HTTP 400');
    expect(logged).toContain('invalid_grant');
    expect(logged).not.toMatch(/leak-|refresh-1/);
  });

  it('redacts tokens from a failed reconnect response', async () => {
    const store = setupStore({
      ...baseRow(),
      rootInternalId: 'vk-group-oauth:1',
    });
    const service = new RefreshIntegrationService(
      {
        getSocialIntegration: () => ({
          refreshToken: vi.fn().mockResolvedValue(pair(2)),
          reConnect: vi.fn().mockRejectedValue(
            Object.assign(new Error('groups.get failed'), {
              response: { data: { access_token: 'leak-reconnect' } },
            })
          ),
        }),
      } as never,
      store.integrationService as never,
      {} as never
    );
    service.lockStore = new MemoryLockStore();

    await expect(service.refresh({ ...store.row } as never)).rejects.toThrow(
      'groups.get failed'
    );
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('leak-reconnect');
  });
});

describe('RefreshIntegrationService refresh from a post workflow snapshot', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('reuses the pair the scheduled refresh stored after the snapshot', async () => {
    const store = setupStore({
      ...baseRow(),
      token: 'access-2',
      refreshToken: 'refresh-2&&&&device-1',
      tokenExpiration: new Date(Date.now() + 40 * 60 * 1000),
    });
    const providerRefresh = vi.fn();
    const { service } = createService(store, providerRefresh);

    const result = await service.refreshFromLatest(baseRow() as never, 'cause');

    expect(providerRefresh).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      accessToken: 'access-2',
      refreshToken: 'refresh-2&&&&device-1',
    });
    expect((result as { expiresIn: number }).expiresIn).toBeGreaterThan(2300);
  });

  it('refreshes with the stored refresh token when the stored pair is due', async () => {
    const store = setupStore({
      ...baseRow(),
      token: 'access-2',
      refreshToken: 'refresh-2&&&&device-1',
      tokenExpiration: new Date(Date.now() - 1000),
    });
    const providerRefresh = vi.fn().mockResolvedValue(pair(3));
    const { service } = createService(store, providerRefresh);

    await service.refreshFromLatest(baseRow() as never);

    expect(providerRefresh).toHaveBeenCalledWith('refresh-2&&&&device-1');
    expect(store.row.token).toBe('access-3');
  });

  it('does not refresh or notify again a channel that is already disconnected', async () => {
    const store = setupStore({ ...baseRow(), refreshNeeded: true });
    const providerRefresh = vi.fn();
    const { service } = createService(store, providerRefresh);

    await expect(service.refreshFromLatest(baseRow() as never)).resolves.toBe(
      false
    );
    expect(providerRefresh).not.toHaveBeenCalled();
    expect(
      store.integrationService.informAboutRefreshError
    ).not.toHaveBeenCalled();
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
