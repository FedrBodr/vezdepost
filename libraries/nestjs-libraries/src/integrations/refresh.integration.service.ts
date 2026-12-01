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
import {
  KeyValueStore,
  redisKeyValueStore,
} from '@gitroom/nestjs-libraries/integrations/social/telegram.kv.store';

// One refresh per integration at a time across the backend and the workers:
// with rotating refresh tokens (VK ID) two concurrent refreshes of the same
// token leave the loser with invalid_grant and a disconnected channel.
const REFRESH_LOCK_TTL_MS = 5 * 60 * 1000;
const REFRESH_LOCK_WAIT_MS = 4 * 60 * 1000;
const REFRESH_LOCK_POLL_MS = 1000;

@Injectable()
export class RefreshIntegrationService {
  constructor(
    private _integrationManager: IntegrationManager,
    @Inject(forwardRef(() => IntegrationService))
    private _integrationService: IntegrationService,
    private _temporalService: TemporalService
  ) {}

  lockStore: KeyValueStore = redisKeyValueStore;
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  async refresh(
    integration: Integration,
    cause = '',
    options: { scheduled?: boolean } = {}
  ): Promise<false | AuthTokenDetails> {
    return this.withRefreshLock(integration.id, async () => {
      // The caller's copy may be older than a refresh that finished while it
      // waited for the lock: that refresh's pair is used as is
      const latest = await this.latestIntegration(integration);
      const rotated = this.rotatedPair(integration, latest);
      if (rotated) {
        return rotated;
      }
      return this.refreshLocked(
        latest && !latest.deletedAt ? latest : integration,
        cause,
        options
      );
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

    await this._integrationService.createOrUpdateIntegration(
      undefined,
      !!socialProvider.oneTimeToken,
      integration.organizationId,
      integration.name,
      integration.picture!,
      'social',
      integration.internalId,
      integration.providerIdentifier,
      refresh.accessToken,
      refresh.refreshToken,
      refresh.expiresIn
    );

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

  // Waits for the integration's refresh lock. A Redis failure or a lock held
  // past the wait does not block the refresh: the stored pair is re-read and
  // compared anyway.
  private async withRefreshLock<T>(
    integrationId: string,
    fn: () => Promise<T>
  ): Promise<T> {
    const key = `integration:refresh-lock:${integrationId}`;
    const owner = randomUUID();
    const deadline = Date.now() + REFRESH_LOCK_WAIT_MS;
    let locked = false;
    while (true) {
      locked = !!(await this.lockStore
        .set(key, owner, 'PX', REFRESH_LOCK_TTL_MS, 'NX')
        .catch(() => 'unavailable'));
      if (locked || Date.now() >= deadline) {
        break;
      }
      await this.sleep(REFRESH_LOCK_POLL_MS);
    }

    try {
      return await fn();
    } finally {
      if (locked) {
        const holder = await this.lockStore.get(key).catch(() => null);
        if (holder === owner) {
          await this.lockStore.del(key).catch(() => undefined);
        }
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

      // A pair saved meanwhile outside the lock (a reconnect) explains the
      // rejection: keep the channel and use it
      const rotated = this.rotatedPair(
        integration,
        await this.latestIntegration(integration)
      );
      if (rotated) {
        return rotated;
      }

      // informAboutRefreshError (with the failure cause) already notifies
      // the user, and refreshNeeded sets the same flag disconnectChannel
      // would — calling disconnectChannel here sent a second, cause-less
      // copy of the same email for every failed refresh.
      await this._integrationService.refreshNeeded(
        integration.organizationId,
        integration.id
      );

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
        err?.response?.data || err?.message || err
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
