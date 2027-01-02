import {
  continueAsNew,
  proxyActivities,
  sleep,
  workflowInfo,
} from '@temporalio/workflow';
import { ObjectStorageActivity } from '@gitroom/orchestrator/activities/object.storage.activity';

// A pass takes a few minutes, and up to an hour while it finishes a big file on
// a bad connection. The next one goes on from there, so nothing is retried.
const { transferUploads } = proxyActivities<ObjectStorageActivity>({
  startToCloseTimeout: '2 hours',
  heartbeatTimeout: '3 minutes',
  retry: { maximumAttempts: 1 },
});

const MAX_PASSES_PER_RUN = 200;

export async function objectStorageWorkflowV1(): Promise<void> {
  for (let pass = 1; ; pass++) {
    let more = false;
    try {
      ({ more } = await transferUploads());
    } catch (err) {
      // the next pass starts from what is on the disk and in the storage
    }
    if (!more) {
      await sleep('5 minutes');
    }
    if (workflowInfo().continueAsNewSuggested || pass >= MAX_PASSES_PER_RUN) {
      return await continueAsNew<typeof objectStorageWorkflowV1>();
    }
  }
}
