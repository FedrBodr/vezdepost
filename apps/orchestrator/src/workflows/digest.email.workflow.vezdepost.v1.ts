import {
  condition,
  continueAsNew,
  proxyActivities,
  setHandler,
  sleep,
} from '@temporalio/workflow';
import { Email, emailSignal } from '@gitroom/orchestrator/signals/email.signal';
import { EmailActivity } from '@gitroom/orchestrator/activities/email.activity';

const { getUserOrgs, sendDigestEmail } = proxyActivities<EmailActivity>({
  startToCloseTimeout: '10 minute',
  taskQueue: 'main',
  cancellationType: 'ABANDON',
  retry: {
    maximumAttempts: 3,
    backoffCoefficient: 1,
    initialInterval: '2 minutes',
  },
});

// Who gets the digest and its texts are decided in the activity, so a change
// there needs no new version. Upstream has its own digestEmailWorkflowV2.
export async function digestEmailWorkflowVezdepostV1({
  organizationId,
  queue = [],
}: {
  organizationId: string;
  queue?: Email[];
}) {
  setHandler(emailSignal, (data) => {
    queue.push(...data);
  });

  await condition(() => queue.length > 0);
  await sleep(3600000);

  const items = queue.splice(0, queue.length);
  const org = await getUserOrgs(organizationId);

  for (const { user } of org.users) {
    await sendDigestEmail({ organizationId, userId: user.id, items });
  }

  return await continueAsNew<typeof digestEmailWorkflowVezdepostV1>({
    organizationId,
    queue,
  });
}
