import {
  continueAsNew,
  proxyActivities,
  sleep,
  workflowInfo,
} from '@temporalio/workflow';
import { IntegrationsActivity } from '@gitroom/orchestrator/activities/integrations.activity';

const { getIntegrationsById } = proxyActivities<IntegrationsActivity>({
  startToCloseTimeout: '10 minute',
  retry: {
    maximumAttempts: 3,
    backoffCoefficient: 1,
    initialInterval: '2 minutes',
  },
});

// A transient provider failure (VK ID 429/5xx) fails the activity and is
// retried here; a definitive rejection returns false with refreshNeeded set.
const { scheduledRefreshToken } = proxyActivities<IntegrationsActivity>({
  startToCloseTimeout: '10 minute',
  retry: {
    maximumAttempts: 4,
    backoffCoefficient: 2,
    initialInterval: '1 minute',
  },
});

// The refresh runs up to this much before tokenExpiration. Channels whose
// timers fired together (after a server restart) drift apart instead of
// hitting the provider in one burst every cycle.
const MAX_REFRESH_JITTER_MS = 5 * 60 * 1000;

// When the activity retries are used up the stored refresh token is still
// unspent, so the refresh is tried again after this pause.
const TRANSIENT_FAILURE_PAUSE_MS = 15 * 60 * 1000;

// An expired stored token can mean another refresh is still running: a v1
// activity left over when docs/server-scripts/47 terminated its workflow
// (one attempt runs up to 10 minutes), or a post. Refreshing the same
// rotating token concurrently would spend it twice, so the integration is
// read again after this wait before refreshing.
const EXPIRED_TOKEN_GRACE_MS = 11 * 60 * 1000;

// Each cycle adds a few history events; a long provider outage (a pause every
// 15 minutes) must not grow the history without bound.
const MAX_ITERATIONS_PER_RUN = 200;

const isActive = (
  integration: Awaited<ReturnType<typeof getIntegrationsById>>
) =>
  !!integration &&
  !integration.deletedAt &&
  !integration.inBetweenSteps &&
  !integration.refreshNeeded;

export async function refreshTokenWorkflowV2({
  organizationId,
  integrationId,
  retrying = false,
  plannedExpiration,
}: {
  integrationId: string;
  organizationId: string;
  // set when continuing as new in the middle of transient-failure retries
  retrying?: boolean;
  // the expiration those retries are for: a pair stored while the run was
  // continuing as new must end the retries, not be refreshed right away
  plannedExpiration?: number;
}): Promise<boolean> {
  // The refresh time is planned per tokenExpiration value: when a post (or a
  // reconnect) stored a new pair while we slept, the new expiration is
  // planned instead of refreshing a token that was just issued.
  let refreshAt = 0;
  // the expiration already waited out once (EXPIRED_TOKEN_GRACE_MS)
  let graceWaitedFor: number | undefined;
  // the expiration a successful refresh left in place (it did not move)
  let refreshedExpiration: number | undefined;

  for (let iteration = 1; ; iteration++) {
    const integration = await getIntegrationsById(
      integrationId,
      organizationId
    );
    if (!isActive(integration) || !integration!.tokenExpiration) {
      return false;
    }

    const expiration = new Date(integration!.tokenExpiration).getTime();
    if (expiration !== plannedExpiration) {
      // a new pair stored by someone else ends the transient-failure retries
      if (plannedExpiration !== undefined) {
        retrying = false;
      }
      plannedExpiration = expiration;
      const untilExpiration = Math.max(expiration - Date.now(), 0);
      // Math.random is deterministic in a workflow (seeded per execution)
      const jitter = Math.floor(
        Math.random() * Math.min(MAX_REFRESH_JITTER_MS, untilExpiration / 2)
      );
      refreshAt = expiration - jitter;
    }

    const expired = !(expiration > Date.now());
    if (expired && !retrying && expiration === refreshedExpiration) {
      // our own refresh succeeded without moving the expiration: nothing
      // left to schedule
      return false;
    }

    if (expired && !retrying && graceWaitedFor !== expiration) {
      // a refresh may still be in flight elsewhere: read again afterwards;
      // a new expiration is then planned, an unchanged one is refreshed
      graceWaitedFor = expiration;
      await sleep(EXPIRED_TOKEN_GRACE_MS);
    } else if (!retrying && refreshAt - Date.now() > 0) {
      // re-read after the sleep: the integration might have been deleted or
      // refreshed by a post in the meantime
      await sleep(refreshAt - Date.now());
    } else {
      try {
        await scheduledRefreshToken(integration!);
        retrying = false;
        // the stored expiration normally moves now; if it did not, the next
        // attempt waits for the expiration instead of refreshing in a loop
        refreshAt = expiration;
        refreshedExpiration = expiration;
      } catch (err) {
        retrying = true;
        await sleep(TRANSIENT_FAILURE_PAUSE_MS);
      }
    }

    if (
      workflowInfo().continueAsNewSuggested ||
      iteration >= MAX_ITERATIONS_PER_RUN
    ) {
      return await continueAsNew<typeof refreshTokenWorkflowV2>({
        organizationId,
        integrationId,
        // without retries the next run plans the expiration afresh
        ...(retrying ? { retrying, plannedExpiration } : {}),
      });
    }
  }
}
