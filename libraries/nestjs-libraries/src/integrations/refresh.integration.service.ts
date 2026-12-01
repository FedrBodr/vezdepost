import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { Integration } from '@prisma/client';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import {
  AuthTokenDetails,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { TemporalService } from 'nestjs-temporal-core';
import { randomUUID } from 'crypto';
import { redactTokens } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

// One refresh per integration at a time across the backend and the workers:
// with rotating refresh tokens (VK ID) two concurrent refreshes of the same
// token leave the loser with invalid_grant and a disconnected channel. The
// holder renews the lock while its request runs, so it never expires under a
// slow provider; it expires on its own only when the holder process is gone.
const REFRESH_LOCK_TTL_MS = 60 * 1000;
const REFRESH_LOCK_RENEW_MS = 20 * 1000;
const REFRESH_LOCK_WAIT_MS = 5 * 60 * 1000;
const REFRESH_LOCK_POLL_MS = 1000;
// ioredis queues commands while Redis is down (maxRetriesPerRequest: null):
// a lock operation that doesn't answer in time counts as Redis unavailable
const REFRESH_LOCK_OP_TIMEOUT_MS = 2000;

const RENEW_IF_OWNER = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;
const DELETE_IF_OWNER = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

export type RefreshLockStore = {
  set(
    key: string,
    value: string,
    ...args: Array<string | number>
  ): Promise<unknown>;
  eval(
    script: string,
    keys: number,
    ...args: Array<string | number>
  ): Promise<unknown>;
};

// Another refresh of the same integration held the lock for the whole wait.
// It is transient: the scheduled refresh retries it, and the channel is never
// disconnected for it.
export class RefreshLockBusy extends Error {
  readonly transient = true;

  constructor(integrationId: string) {
    super(
      `Another token refresh of integration ${integrationId} is still running`
    );
    this.name = 'RefreshLockBusy';
  }
}

const withTimeout = <T>(promise: Promise<T>, ms: number) =>
  new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('refresh lock operation timed out')),
      ms
    );
    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error) => {
        clearTimeout(timeout);
        reject(error);
      }
    );
  });

@Injectable()
export class RefreshIntegrationService {
  constructor(
    private _integrationManager: IntegrationManager,
    @Inject(forwardRef(() => IntegrationService))
    private _integrationService: IntegrationService,
    private _temporalService: TemporalService
  ) {}

  lockStore: RefreshLockStore = ioRedis as unknown as RefreshLockStore;
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  async refresh(
    integration: Integration,
    cause = '',
    options: { scheduled?: boolean } = {}
  ): Promise<false | AuthTokenDetails> {
    return this.withRefreshLock(integration.id, async (locked) => {
      const latest = await this.latestIntegration(integration);
      // A channel deleted meanwhile is never refreshed (or restored), and one
      // disconnected meanwhile is not refreshed and notified again
      if (
        !latest ||
        latest.deletedAt ||
        (latest.refreshNeeded && !integration.refreshNeeded)
      ) {
        return false as const;
      }

      // The caller's copy may be older than a refresh that finished while it
      // waited for the lock: that refresh's pair is used as is
      const rotated = this.rotatedPair(integration, latest);
      if (rotated) {
        return rotated;
      }

      // Without the lock the holder may be spending this very refresh token
      if (locked === 'busy') {
        throw new RefreshLockBusy(integration.id);
      }

      return this.refreshLocked(latest, cause, options);
    });
  }

  private async refreshLocked(
    integration: Integration,
    cause: string,
    options: { scheduled?: boolean }
  ): Promise<false | AuthTokenDetails> {
    const socialProvider = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    const refresh = await this.refreshProcess(
      integration,
      socialProvider,
      cause,
      options
    );

    if (!refresh) {
      return false as const;
    }

    // Saved only over the pair it replaced, and never on a deleted channel
    const saved = await this._integrationService.saveRefreshedTokens(
      integration.organizationId,
      integration.id,
      integration.refreshToken,
      refresh.accessToken,
      refresh.refreshToken || '',
      refresh.expiresIn
    );
    if (!saved) {
      const latest = await this.latestIntegration(integration);
      return (latest && this.rotatedPair(integration, latest)) || false;
    }

    return refresh;
  }

  // A post workflow refreshes with the integration it loaded when it started.
  // A channel that is already disconnected is not refreshed (and notified)
  // again; a pair the scheduled refresh rotated since the snapshot is reused
  // by refresh() instead of spending the stale refresh token.
  async refreshFromLatest(
    integration: Integration,
    cause = ''
  ): Promise<false | AuthTokenDetails> {
    const latest = await this.latestIntegration(integration);
    if (!latest || latest.deletedAt || latest.refreshNeeded) {
      return false as const;
    }
    return this.refresh(integration, cause);
  }

  private async latestIntegration(integration: Integration) {
    return (
      (await this._integrationService.getIntegrationById(
        integration.organizationId,
        integration.id
      )) || undefined
    );
  }

  // The stored pair when another refresh replaced the caller's access token
  // and it is not due for refresh yet
  private rotatedPair(
    integration: Integration,
    latest: Integration | undefined
  ): AuthTokenDetails | undefined {
    const now = Date.now();
    if (
      !latest ||
      latest.deletedAt ||
      latest.refreshNeeded ||
      !latest.token ||
      latest.token === integration.token ||
      (latest.tokenExpiration && latest.tokenExpiration.getTime() <= now)
    ) {
      return undefined;
    }
    return {
      id: latest.internalId,
      name: latest.name,
      accessToken: latest.token,
      refreshToken: latest.refreshToken || '',
      expiresIn: latest.tokenExpiration
        ? Math.floor((latest.tokenExpiration.getTime() - now) / 1000)
        : 0,
      picture: latest.picture || '',
      username: latest.profile || '',
    };
  }

  // Runs fn holding the integration's refresh lock ('held'), after the wait
  // ran out ('busy'), or without a lock when Redis doesn't answer
  // ('unavailable': the conditional token writes still keep the stored pair
  // consistent).
  private async withRefreshLock<T>(
    integrationId: string,
    fn: (locked: 'held' | 'busy' | 'unavailable') => Promise<T>
  ): Promise<T> {
    const key = `integration:refresh-lock:${integrationId}`;
    const owner = randomUUID();
    const deadline = Date.now() + REFRESH_LOCK_WAIT_MS;
    let locked: 'held' | 'busy' | 'unavailable' = 'busy';
    while (true) {
      try {
        const set = await withTimeout(
          this.lockStore.set(key, owner, 'PX', REFRESH_LOCK_TTL_MS, 'NX'),
          REFRESH_LOCK_OP_TIMEOUT_MS
        );
        if (set) {
          locked = 'held';
        }
      } catch (err) {
        console.warn(
          `Refresh lock unavailable for integration ${integrationId}: ${
            (err as Error)?.message
          }`
        );
        locked = 'unavailable';
      }
      if (locked !== 'busy' || Date.now() >= deadline) {
        break;
      }
      await this.sleep(REFRESH_LOCK_POLL_MS);
    }

    const ownerOp = (script: string, ...args: Array<string | number>) =>
      withTimeout(
        Promise.resolve().then(() =>
          this.lockStore.eval(script, 1, key, owner, ...args)
        ),
        REFRESH_LOCK_OP_TIMEOUT_MS
      ).catch(() => undefined);

    const renew =
      locked === 'held'
        ? setInterval(
            () => ownerOp(RENEW_IF_OWNER, REFRESH_LOCK_TTL_MS),
            REFRESH_LOCK_RENEW_MS
          )
        : undefined;
    renew?.unref?.();

    try {
      return await fn(locked);
    } finally {
      if (renew) {
        clearInterval(renew);
        await ownerOp(DELETE_IF_OWNER);
      }
    }
  }

  public async setBetweenSteps(integration: Integration, cause = '') {
    await this._integrationService.setBetweenRefreshSteps(integration.id);
    await this._integrationService.informAboutRefreshError(
      integration.organizationId,
      integration,
      cause
    );
  }

  public async startRefreshWorkflow(
    orgId: string,
    id: string,
    integration: SocialProvider
  ) {
    if (!integration.refreshCron) {
      return false;
    }

    const client = this._temporalService.client.getRawClient();
    if (!client) {
      throw new Error('Temporal client is unavailable');
    }

    return client.workflow.start(`refreshTokenWorkflowV2`, {
      workflowId: `refresh_${id}`,
      args: [{ integrationId: id, organizationId: orgId }],
      taskQueue: 'main',
      workflowIdConflictPolicy: 'TERMINATE_EXISTING',
    });
  }

  private async refreshProcess(
    integration: Integration,
    socialProvider: SocialProvider,
    cause = '',
    options: { scheduled?: boolean } = {}
  ): Promise<AuthTokenDetails | false> {
    let refreshError: any = undefined;
    const refresh: false | AuthTokenDetails = await socialProvider
      .refreshToken(integration.refreshToken)
      .catch((err) => {
        refreshError = err;
        return false as const;
      });

    if (!refresh || !refresh.accessToken) {
      console.error(
        `Refresh failed for ${integration.providerIdentifier} (${
          integration.id
        }): ${describeRefreshError(refreshError)}`
      );

      // The scheduled refresh runs before anything rejected the token, so a
      // provider-reported transient failure is rethrown for the activity
      // retry instead of disconnecting a channel whose token may still work.
      if (options.scheduled && isTransientRefreshError(refreshError)) {
        throw refreshError;
      }

      // informAboutRefreshError (with the failure cause) already notifies
      // the user, and refreshNeeded sets the same flag disconnectChannel
      // would — calling disconnectChannel here sent a second, cause-less
      // copy of the same email for every failed refresh.
      // Only the pair that was rejected is disconnected: a pair saved
      // meanwhile outside the lock (a reconnect) keeps the channel.
      const disconnected =
        await this._integrationService.refreshNeededIfRefreshToken(
          integration.organizationId,
          integration.id,
          integration.refreshToken
        );
      if (!disconnected) {
        const latest = await this.latestIntegration(integration);
        return (latest && this.rotatedPair(integration, latest)) || false;
      }

      await this._integrationService.informAboutRefreshError(
        integration.organizationId,
        integration,
        socialProvider.refreshErrorMessage?.(refreshError) || cause
      );

      return false;
    }

    if (
      !socialProvider.reConnect ||
      integration.rootInternalId === integration.internalId
    ) {
      return refresh;
    }

    let reConnect;
    try {
      reConnect = await socialProvider.reConnect(
        integration.rootInternalId,
        integration.internalId,
        refresh.accessToken
      );
    } catch (err: any) {
      console.error(
        `Could not reconnect ${integration.providerIdentifier} integration ${integration.id} after a successful token refresh`,
        redactTokens(
          String(JSON.stringify(err?.response?.data) || err?.message || err)
        ).slice(0, 500)
      );
      throw err;
    }

    return {
      ...refresh,
      ...reConnect,
    };
  }
}

const isTransientRefreshError = (error: unknown) =>
  !!error &&
  typeof error === 'object' &&
  (error as { transient?: unknown }).transient === true;

// Only the message and the provider's response body: the error details can
// also carry the token request body with the refresh token.
const describeRefreshError = (error: unknown) => {
  if (!error) {
    return 'no access token returned';
  }
  if (!(error instanceof Error)) {
    return 'unknown error';
  }
  const details = (
    error as { details?: Array<{ json?: unknown; status?: unknown }> }
  ).details?.[0];
  const json = details?.json;
  return `${error.name}: ${redactTokens(error.message)}${
    typeof details?.status === 'number' ? ` HTTP ${details.status}` : ''
  }${
    typeof json === 'string' && json !== '{}'
      ? ` response=${redactTokens(json).slice(0, 300)}`
      : ''
  }`;
};
