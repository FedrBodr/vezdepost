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
}: {
  integrationId: string;
  organizationId: string;
}): Promise<boolean> {
  while (true) {
    let integration = await getIntegrationsById(integrationId, organizationId);
    if (!isActive(integration)) {
      return false;
    }

    const untilExpiration =
      new Date(integration!.tokenExpiration!).getTime() - Date.now();
    if (!(untilExpiration > 0)) {
      return false;
    }

    // Math.random is deterministic in a workflow (seeded per execution)
    const jitter = Math.floor(
      Math.random() * Math.min(MAX_REFRESH_JITTER_MS, untilExpiration / 2)
    );
    await sleep(untilExpiration - jitter);

    while (true) {
      // while we were sleeping, the integration might have been deleted or
      // refreshed by a post
      integration = await getIntegrationsById(integrationId, organizationId);
      if (!isActive(integration)) {
        return false;
      }

      try {
        await scheduledRefreshToken(integration!);
        break;
      } catch (err) {
        await sleep(TRANSIENT_FAILURE_PAUSE_MS);
      }
    }

    if (workflowInfo().continueAsNewSuggested) {
      return await continueAsNew<typeof refreshTokenWorkflowV2>({
        organizationId,
        integrationId,
      });
    }
  }
}
