import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { Integration } from '@prisma/client';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import {
  AuthTokenDetails,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { redactTokens } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { TemporalService } from 'nestjs-temporal-core';
import { AuthService } from '@gitroom/helpers/auth/auth.service';

// For the result of an activity: it is kept in the history of the workflow, which
// hands accessToken to the next activities as the token of the channel
export const sealRefreshed = (details: AuthTokenDetails): AuthTokenDetails => ({
  ...details,
  accessToken: AuthService.sealSecret(details.accessToken, 'token')!,
  refreshToken:
    AuthService.sealSecret(details.refreshToken, 'refreshToken') ?? undefined,
});

@Injectable()
export class RefreshIntegrationService {
  constructor(
    private _integrationManager: IntegrationManager,
    @Inject(forwardRef(() => IntegrationService))
    private _integrationService: IntegrationService,
    private _temporalService: TemporalService
  ) {}
  async refresh(
    integration: Integration,
    cause = '',
    options: { scheduled?: boolean } = {}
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
    // Outside the provider's catch: unreadable credentials say nothing about the
    // channel and must not disconnect it
    const { refreshToken } = AuthService.openIntegration(integration);

    let refreshError: any = undefined;
    const refresh: false | AuthTokenDetails = await socialProvider
      .refreshToken(refreshToken)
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
      // provider-reported transient failure or a network error is rethrown
      // for the activity retry instead of disconnecting a channel whose token
      // may still work.
      if (options.scheduled && isTransientRefreshError(refreshError)) {
        throw refreshError;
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

// Connection-level failures (no answer from the provider): the refresh token
// was never presented, so the refresh can be retried for any provider.
const NETWORK_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ERR_NETWORK',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

const isNetworkError = (error: unknown, depth = 0): boolean => {
  if (!error || typeof error !== 'object' || depth > 4) {
    return false;
  }
  const { name, message, code, cause } = error as {
    name?: unknown;
    message?: unknown;
    code?: unknown;
    cause?: unknown;
  };
  if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) {
    return true;
  }
  // fetch (undici) rejects with TypeError('fetch failed') and the socket
  // error as the cause; AbortSignal.timeout rejects with TimeoutError
  if (name === 'TimeoutError') {
    return true;
  }
  if (name === 'TypeError' && message === 'fetch failed') {
    return true;
  }
  return isNetworkError(cause, depth + 1);
};

const isTransientRefreshError = (error: unknown) =>
  !!error &&
  typeof error === 'object' &&
  ((error as { transient?: unknown }).transient === true ||
    isNetworkError(error));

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
