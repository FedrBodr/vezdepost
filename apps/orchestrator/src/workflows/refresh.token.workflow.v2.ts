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
}: {
  integrationId: string;
  organizationId: string;
  // set when continuing as new in the middle of transient-failure retries
  retrying?: boolean;
}): Promise<boolean> {
  // The refresh time is planned per tokenExpiration value: when a post (or a
  // reconnect) stored a new pair while we slept, the new expiration is
  // planned instead of refreshing a token that was just issued.
  let plannedExpiration: number | undefined;
  let refreshAt = 0;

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

    // An expired token is only refreshed while retrying a transient failure
    // (the refresh token is still unspent); otherwise there is nothing left
    // to schedule, as in v1.
    if (!retrying && !(expiration > Date.now())) {
      return false;
    }

    const delay = refreshAt - Date.now();
    if (!retrying && delay > 0) {
      // re-read after the sleep: the integration might have been deleted or
      // refreshed by a post in the meantime
      await sleep(delay);
    } else {
      try {
        await scheduledRefreshToken(integration!);
        retrying = false;
        // the stored expiration normally moves now; if it did not, the next
        // attempt waits for the expiration instead of refreshing in a loop
        refreshAt = expiration;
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
        ...(retrying ? { retrying } : {}),
      });
    }
  }
}
