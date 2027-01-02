// Start again the workflows that wait for a date, scheduled posts and token
// refreshes, so that they read the channel anew. The last step after
// 54-integration-secrets.sh, in both directions.
//
// Goes to the container through stdin, so it works with any version of the image.
// Run from the operator machine; the lock keeps a deploy from cutting it short:
//   ssh vezdepost 'flock -n /var/lock/vezdepost-autodeploy.lock docker exec -i postiz node - <mode> --before <moment> --apply' < docs/server-scripts/55-restart-waiting-workflows.cjs
//
// Modes:
//   posts      scheduled posts, in portions, the furthest first
//   refresh    token refreshes
//   left       only counts what still runs from before the moment
// --before     workflows started before this moment, ISO with a time zone; those
//              started later are done, so a repeated run continues the previous one
// --batch 100, --pause 30   the size of a portion and the seconds after it
// --apply      without it nothing changes, the numbers are the same
//
// A new start of a workflow that has passed its date would publish the post
// again. So the history of the workflow decides, not the database alone: its
// timer has not fired and is set to the date of the post. Besides, the post is in
// the queue, not a comment, and due in more than an hour.
//
// Exit code: 0 done, 1 an error, 2 wrong arguments, 3 the queue does not keep up.
// It can be stopped and run again at any point.
'use strict';

const HOUR = 60 * 60 * 1000;
// a refresh starts up to 5 minutes before the token expires
const REFRESH_MARGIN = 15 * 60 * 1000;
const DATE_TOLERANCE = 60 * 1000;
const SETTLE_ATTEMPTS = 3;

class QueueError extends Error {}

const waiting = (now, id) => ({
  ...(id ? { id } : {}),
  state: 'QUEUE',
  deletedAt: null,
  parentPostId: null,
  publishDate: { gt: new Date(now + HOUR) },
});
const postSelect = {
  id: true,
  organizationId: true,
  publishDate: true,
  integration: { select: { providerIdentifier: true } },
};

const describe = async (client, workflowId) => {
  try {
    const found = await client.workflow.getHandle(workflowId).describe();
    return {
      type: found.type,
      startTime: found.startTime,
      status: found.status.name,
      busy:
        !!found.raw.pendingActivities?.length ||
        !!found.raw.pendingWorkflowTask,
      // the first steps are done and nothing is left but the timer
      settled:
        !found.raw.pendingActivities?.length &&
        !found.raw.pendingWorkflowTask &&
        found.historyLength > 5,
    };
  } catch (err) {
    if (err?.name === 'WorkflowNotFoundError') {
      return undefined;
    }
    throw err;
  }
};

const toMs = (value) =>
  Number(String(value?.seconds ?? 0)) * 1000 + (value?.nanos ?? 0) / 1e6;

// The moment the workflow waits for; undefined when it does not, or no longer.
// The date of a post can be changed without a new start of its workflow.
const waitsUntil = async (client, workflowId) => {
  const { events } = await client.workflow.getHandle(workflowId).fetchHistory();
  const timers = events.filter((event) => event.timerStartedEventAttributes);
  if (
    timers.length !== 1 ||
    events.some((event) => event.timerFiredEventAttributes)
  ) {
    return undefined;
  }
  return (
    toMs(timers[0].eventTime) +
    toMs(timers[0].timerStartedEventAttributes.startToFireTimeout)
  );
};

// The pause between the portions, and the proof that the last one is waiting
const settle = async ({ client, sleep, pause, log }, portion, isLost) => {
  let left = portion;
  for (let attempt = 0; attempt < SETTLE_ATTEMPTS && left.length; attempt++) {
    await sleep(pause * 1000);
    const next = [];
    for (const item of left) {
      const found = await describe(client, item.workflowId);
      if (found?.status === 'RUNNING') {
        if (!found.settled) {
          next.push(item);
        }
      } else if (await isLost(item, found)) {
        throw new QueueError(
          `${item.workflowId} is ${
            found?.status || 'missing'
          } after the start, stopped`
        );
      }
    }
    left = next;
    if (left.length) {
      log(`  ${left.length} of ${portion.length} are not waiting yet`);
    }
  }
  if (left.length) {
    throw new QueueError(
      `The queue does not keep up: ${left.length} of ${portion.length} are not waiting, stopped`
    );
  }
};

async function restartPosts(options) {
  const { client, prisma, attributes, before, batch, apply, log, now } =
    options;
  const result = {
    restarted: 0,
    already: 0,
    busy: 0,
    missing: 0,
    moved: 0,
    changed: 0,
  };
  const posts = await prisma.post.findMany({
    where: waiting(now()),
    orderBy: [{ publishDate: 'desc' }, { id: 'asc' }],
    select: postSelect,
  });
  log(
    `Scheduled posts: ${posts.length}, the furthest ${
      posts[0]?.publishDate.toISOString() || '-'
    }`
  );

  const isLost = async ({ id }) =>
    !!(await prisma.post.findFirst({ where: waiting(now(), id) }));
  let portion = [];
  const finish = async () => {
    if (portion.length) {
      await settle(options, portion, isLost);
      log(`  ${result.restarted} restarted, the last portion is waiting`);
      portion = [];
    }
  };

  for (const { id } of posts) {
    const workflowId = `post_${id}`;
    const found = await describe(client, workflowId);
    if (found?.status !== 'RUNNING') {
      result.missing++;
      continue;
    }
    if (found.startTime >= before) {
      result.already++;
      continue;
    }
    if (found.busy || !found.type.startsWith('postWorkflow')) {
      result.busy++;
      continue;
    }
    const until = await waitsUntil(client, workflowId);
    if (until === undefined) {
      result.busy++;
      continue;
    }
    // somebody may have made it a draft since the list was read: a workflow
    // started for a draft marks it as failed
    const post = await prisma.post.findFirst({
      where: waiting(now(), id),
      select: postSelect,
    });
    if (!post) {
      result.changed++;
      continue;
    }
    if (Math.abs(until - post.publishDate.getTime()) > DATE_TOLERANCE) {
      log(
        `  ${workflowId} waits for another date than the post has, left alone`
      );
      result.moved++;
      continue;
    }
    if (!apply) {
      result.restarted++;
      continue;
    }

    await client.workflow.start('postWorkflowV112', {
      workflowId,
      taskQueue: 'main',
      workflowIdConflictPolicy: 'TERMINATE_EXISTING',
      args: [
        {
          taskQueue: post.integration.providerIdentifier
            .split('-')[0]
            .toLowerCase(),
          postId: id,
          organizationId: post.organizationId,
        },
      ],
      typedSearchAttributes: attributes(id, post.organizationId),
    });
    const after = await prisma.post.findUnique({
      where: { id },
      select: { state: true, deletedAt: true },
    });
    if (after?.state !== 'QUEUE' || after.deletedAt) {
      log(
        `  ${workflowId} was changed during the start, its state: ${after?.state}`
      );
      await client.workflow.getHandle(workflowId).terminate();
      result.changed++;
      continue;
    }

    result.restarted++;
    portion.push({ id, workflowId });
    if (portion.length >= batch) {
      await finish();
    }
  }
  await finish();
  return result;
}

async function restartRefreshes(options) {
  const { client, prisma, before, batch, apply, log, now } = options;
  const result = { restarted: 0, already: 0, busy: 0, missing: 0 };
  const ids = [];
  for await (const { workflowId, type, startTime } of client.workflow.list({
    query: `ExecutionStatus='Running' AND (WorkflowType='refreshTokenWorkflow' OR WorkflowType='refreshTokenWorkflowV2')`,
  })) {
    if (type.startsWith('refreshTokenWorkflow')) {
      startTime >= before ? result.already++ : ids.push(workflowId);
    }
  }
  log(`Token refreshes from before the moment: ${ids.length}`);

  // it ends at once when the channel needs no refresh
  const isLost = async (_item, found) => found?.status !== 'COMPLETED';
  let portion = [];
  for (const workflowId of ids) {
    const integration = await prisma.integration.findUnique({
      where: { id: workflowId.replace(/^refresh_/, '') },
      select: { id: true, organizationId: true, tokenExpiration: true },
    });
    const found = await describe(client, workflowId);
    if (!integration || found?.status !== 'RUNNING') {
      result.missing++;
      continue;
    }
    // A refresh token may work only once. An expired one is safe: the new run
    // waits for a refresh that may still be going and reads the channel again.
    const left = integration.tokenExpiration
      ? integration.tokenExpiration.getTime() - now()
      : Infinity;
    if (found.busy || (left > 0 && left < REFRESH_MARGIN)) {
      result.busy++;
      continue;
    }
    result.restarted++;
    if (!apply) {
      continue;
    }
    await client.workflow.start('refreshTokenWorkflowV2', {
      workflowId,
      taskQueue: 'main',
      workflowIdConflictPolicy: 'TERMINATE_EXISTING',
      args: [
        {
          integrationId: integration.id,
          organizationId: integration.organizationId,
        },
      ],
    });
    portion.push({ workflowId });
    if (portion.length >= batch) {
      await settle(options, portion, isLost);
      portion = [];
    }
  }
  if (portion.length) {
    await settle(options, portion, isLost);
  }
  return result;
}

// By type and version. The list of Temporal is a few seconds late
async function countLeft({ client, before }) {
  const left = {};
  for await (const { type, startTime } of client.workflow.list({
    query: `ExecutionStatus='Running'`,
  })) {
    if (startTime < before && /^(post|refreshToken)Workflow/.test(type)) {
      left[type] = (left[type] || 0) + 1;
    }
  }
  return left;
}

function readArgs(argv) {
  const { values, positionals } = require('node:util').parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      before: { type: 'string' },
      batch: { type: 'string', default: '100' },
      pause: { type: 'string', default: '30' },
      apply: { type: 'boolean', default: false },
    },
  });
  const before = new Date(values.before || '');
  const batch = Number(values.batch);
  const pause = Number(values.pause);
  if (
    positionals.length !== 1 ||
    !['posts', 'refresh', 'left'].includes(positionals[0]) ||
    !/T.*(Z|[+-]\d\d:\d\d)$/.test(values.before || '') ||
    !(before.getTime() <= Date.now() + 60_000) ||
    !Number.isInteger(batch) ||
    batch < 1 ||
    !(pause >= 1)
  ) {
    throw new Error('wrong arguments');
  }
  return { mode: positionals[0], before, batch, pause, apply: values.apply };
}

// The same as isBillingEnabled of the application, which the image of an older
// version does not have
const billingEnabled = () =>
  !!process.env.BILLING_PROVIDER?.trim() ||
  !!process.env.STRIPE_PUBLISHABLE_KEY ||
  !!process.env.STRIPE_SECRET_KEY;

async function main() {
  let args;
  try {
    args = readArgs(process.argv.slice(2));
  } catch {
    console.error(
      'Usage: node - posts|refresh|left --before 2027-01-10T10:00:00Z [--batch 100] [--pause 30] [--apply]'
    );
    return 2;
  }
  // A new start checks the subscription at once, not on the date of the post
  if (billingEnabled()) {
    console.error('Not made for an installation with subscriptions');
    return 2;
  }

  const { Client, Connection } = require('@temporalio/client');
  const {
    defineSearchAttributeKey,
    SearchAttributeType,
    TypedSearchAttributes,
  } = require('@temporalio/common');
  const { PrismaClient } = require('@prisma/client');
  // the same as temporal.search.attribute.ts
  const postId = defineSearchAttributeKey('postId', SearchAttributeType.TEXT);
  const organizationId = defineSearchAttributeKey(
    'organizationId',
    SearchAttributeType.TEXT
  );

  const connection = await Connection.connect({
    address: process.env.TEMPORAL_ADDRESS || 'localhost:7233',
    ...(process.env.TEMPORAL_TLS === 'true' ? { tls: true } : {}),
    ...(process.env.TEMPORAL_API_KEY
      ? { apiKey: process.env.TEMPORAL_API_KEY }
      : {}),
  });
  const prisma = new PrismaClient();
  const options = {
    ...args,
    prisma,
    client: new Client({
      connection,
      namespace: process.env.TEMPORAL_NAMESPACE || 'default',
    }),
    attributes: (post, org) =>
      new TypedSearchAttributes([
        { key: postId, value: post },
        { key: organizationId, value: org },
      ]),
    log: (line) => console.log(`${new Date().toISOString()} ${line}`),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  };
  try {
    if (args.mode !== 'left') {
      const restart = args.mode === 'posts' ? restartPosts : restartRefreshes;
      options.log(JSON.stringify(await restart(options)));
      if (!args.apply) {
        options.log('Dry run only; nothing changed. Re-run with --apply.');
      }
    }
    options.log(
      `Still running from before the moment: ${JSON.stringify(
        await countLeft(options)
      )}`
    );
    return 0;
  } catch (err) {
    if (err instanceof QueueError) {
      options.log(err.message);
      return 3;
    }
    throw err;
  } finally {
    await prisma.$disconnect();
    await connection.close();
  }
}

module.exports = { restartPosts, restartRefreshes, readArgs, billingEnabled };

// "node -" has no file name; the tests load it as a module
if (module.id === '[stdin]' || require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      // Only the name: a Prisma message can quote the data of the query
      console.error(
        `Failed: ${err?.name || 'unknown error'} ${err?.code || ''}`
      );
      process.exitCode = 1;
    }
  );
}
