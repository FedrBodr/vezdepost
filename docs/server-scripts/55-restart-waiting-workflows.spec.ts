import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isBillingEnabled } from '@gitroom/helpers/utils/is.billing.enabled';

const { restartPosts, restartRefreshes, readArgs, billingEnabled } =
  createRequire(join(process.cwd(), 'package.json'))(
    './docs/server-scripts/55-restart-waiting-workflows.cjs'
  );

const HOUR = 60 * 60 * 1000;
const now = Date.parse('2027-01-10T12:00:00Z');
const before = new Date('2027-01-10T10:00:00Z');
const old = new Date('2027-01-01T00:00:00Z');

type Run = {
  type: string;
  startTime: Date;
  status: string;
  pendingActivities?: unknown[];
  pendingWorkflowTask?: unknown;
  historyLength: number;
  // when its timer fires; the history has the event once it has fired
  due?: Date | null;
  fired?: boolean;
};
let posts: Record<string, any>;
let channels: Record<string, any>;
let runs: Record<string, Run>;
let start: ReturnType<typeof vi.fn>;
let terminated: string[];
let sleep: ReturnType<typeof vi.fn>;
let onStart: (id: string) => void;

const post = (id: string, data = {}) => {
  posts[id] = {
    id,
    organizationId: 'org',
    state: 'QUEUE',
    deletedAt: null,
    parentPostId: null,
    publishDate: new Date(now + 48 * HOUR),
    integration: { providerIdentifier: 'vk-group' },
    ...data,
  };
  runs[`post_${id}`] = run({ due: posts[id].publishDate });
};
const run = (data: Partial<Run> = {}): Run => ({
  type: 'postWorkflowV112',
  startTime: old,
  status: 'RUNNING',
  historyLength: 11,
  ...data,
});

const matches = (row: any, where: any) =>
  (!where.id || row.id === where.id) &&
  row.state === where.state &&
  row.deletedAt === where.deletedAt &&
  row.parentPostId === where.parentPostId &&
  row.publishDate > where.publishDate.gt;

const deps = (options = {}) => ({
  prisma: {
    post: {
      findMany: async ({ where }: any) =>
        Object.values(posts)
          .filter((row) => matches(row, where))
          .sort((a, b) => b.publishDate - a.publishDate),
      findFirst: async ({ where }: any) =>
        Object.values(posts).find((row) => matches(row, where)) || null,
      findUnique: async ({ where }: any) => posts[where.id] || null,
    },
    integration: {
      findUnique: async ({ where }: any) => channels[where.id] || null,
    },
  },
  client: {
    workflow: {
      start,
      getHandle: (id: string) => ({
        describe: async () => {
          const found = runs[id];
          if (!found) {
            throw Object.assign(new Error('not found'), {
              name: 'WorkflowNotFoundError',
            });
          }
          return {
            type: found.type,
            startTime: found.startTime,
            status: { name: found.status },
            historyLength: found.historyLength,
            raw: {
              pendingActivities: found.pendingActivities || [],
              pendingWorkflowTask: found.pendingWorkflowTask,
            },
          };
        },
        fetchHistory: async () => {
          const { due, fired } = runs[id];
          const long = (value: number) => ({ toString: () => String(value) });
          return {
            events: [
              { workflowExecutionStartedEventAttributes: {} },
              ...(due
                ? [
                    {
                      eventTime: { seconds: long(old.getTime() / 1000) },
                      timerStartedEventAttributes: {
                        startToFireTimeout: {
                          seconds: long((due.getTime() - old.getTime()) / 1000),
                          nanos: 5,
                        },
                      },
                    },
                  ]
                : []),
              ...(fired ? [{ timerFiredEventAttributes: {} }] : []),
            ],
          };
        },
        terminate: async () => {
          terminated.push(id);
        },
      }),
      list: async function* () {
        for (const [workflowId, found] of Object.entries(runs)) {
          yield { workflowId, type: found.type, startTime: found.startTime };
        }
      },
    },
  },
  attributes: (postId: string, organizationId: string) => ({
    postId,
    organizationId,
  }),
  before,
  batch: 100,
  pause: 30,
  apply: true,
  log: vi.fn(),
  sleep,
  now: () => now,
  ...options,
});

beforeEach(() => {
  posts = {};
  channels = {};
  runs = {};
  terminated = [];
  onStart = () => undefined;
  sleep = vi.fn().mockResolvedValue(undefined);
  start = vi.fn(async (type: string, { workflowId }: any) => {
    runs[workflowId] = run({ type, startTime: new Date(now) });
    onStart(workflowId);
  });
});

describe('posts', () => {
  it('starts the same post again in one call, as the application does', async () => {
    post('a');

    await expect(restartPosts(deps())).resolves.toMatchObject({ restarted: 1 });

    expect(start).toHaveBeenCalledExactlyOnceWith('postWorkflowV112', {
      workflowId: 'post_a',
      taskQueue: 'main',
      workflowIdConflictPolicy: 'TERMINATE_EXISTING',
      args: [{ taskQueue: 'vk', postId: 'a', organizationId: 'org' }],
      // deletePost finds the workflow by them
      typedSearchAttributes: { postId: 'a', organizationId: 'org' },
    });
  });

  it('changes nothing without --apply', async () => {
    post('a');
    await expect(restartPosts(deps({ apply: false }))).resolves.toMatchObject({
      restarted: 1,
    });
    expect(start).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    ['a comment', { parentPostId: 'root' }],
    ['a draft', { state: 'DRAFT' }],
    ['a published post', { state: 'PUBLISHED' }],
    ['a deleted post', { deletedAt: new Date() }],
    [
      'a post that is due within the hour',
      { publishDate: new Date(now + HOUR / 2) },
    ],
    ['a post whose date has passed', { publishDate: new Date(now - HOUR) }],
  ])('leaves %s alone', async (_name, data) => {
    post('a', data);
    await restartPosts(deps());
    expect(start).not.toHaveBeenCalled();
  });

  it.each([
    ['already', 'started after the moment', { startTime: new Date(now) }],
    ['busy', 'with an activity running', { pendingActivities: [{}] }],
    ['busy', 'with a step to take', { pendingWorkflowTask: {} }],
    // the post is being published, its date was moved meanwhile
    ['busy', 'whose timer has fired', { fired: true }],
    ['busy', 'that has not set its timer', { due: null }],
    ['moved', 'that waits for another date', { due: new Date(now + 5 * HOUR) }],
    ['missing', 'that is over', { status: 'TERMINATED' }],
  ])('counts as %s a workflow %s', async (name, _text, data) => {
    post('a');
    Object.assign(runs.post_a, data);
    await expect(restartPosts(deps())).resolves.toMatchObject({
      restarted: 0,
      [name]: 1,
    });
    expect(start).not.toHaveBeenCalled();
  });

  it('counts a post without a workflow', async () => {
    post('a');
    delete runs.post_a;
    await expect(restartPosts(deps())).resolves.toMatchObject({ missing: 1 });
  });

  it('reads the post again right before the start', async () => {
    post('a');
    const options = deps();
    const handle = options.client.workflow.getHandle;
    options.client.workflow.getHandle = (id: string) => ({
      ...handle(id),
      // the last call before the start
      fetchHistory: async () => {
        // somebody makes it a draft after the list was read
        posts.a.state = 'DRAFT';
        return handle(id).fetchHistory();
      },
    });
    await expect(restartPosts(options)).resolves.toMatchObject({ changed: 1 });
    expect(start).not.toHaveBeenCalled();
  });

  it('ends the new workflow when the post was changed during the start', async () => {
    post('a');
    onStart = () => (posts.a.state = 'DRAFT');
    await expect(restartPosts(deps())).resolves.toMatchObject({
      restarted: 0,
      changed: 1,
    });
    expect(terminated).toEqual(['post_a']);
  });

  it('goes in portions, the furthest first, and waits after each', async () => {
    for (let i = 0; i < 5; i++) {
      post(`p${i}`, { publishDate: new Date(now + (i + 2) * HOUR) });
    }
    await expect(restartPosts(deps({ batch: 2 }))).resolves.toMatchObject({
      restarted: 5,
    });
    expect(start.mock.calls.map(([, { workflowId }]) => workflowId)).toEqual([
      'post_p4',
      'post_p3',
      'post_p2',
      'post_p1',
      'post_p0',
    ]);
    expect(sleep.mock.calls).toEqual([[30_000], [30_000], [30_000]]);
  });

  it('stops when a portion does not get to its timer', async () => {
    for (let i = 0; i < 4; i++) {
      post(`p${i}`);
    }
    onStart = (id) => (runs[id].pendingWorkflowTask = {});
    await expect(restartPosts(deps({ batch: 2 }))).rejects.toThrow(
      'does not keep up'
    );
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('stops when a restarted workflow has ended, the post still waits', async () => {
    post('a');
    onStart = (id) => (runs[id].status = 'FAILED');
    await expect(restartPosts(deps())).rejects.toThrow('post_a');
  });

  it('a repeated run continues from where it stopped', async () => {
    post('a');
    post('b');
    start.mockImplementationOnce(start.getMockImplementation()!);
    start.mockRejectedValueOnce(new Error('connection lost'));
    await expect(restartPosts(deps())).rejects.toThrow('connection lost');

    await expect(restartPosts(deps())).resolves.toMatchObject({
      restarted: 1,
      already: 1,
    });
  });
});

describe('token refreshes', () => {
  const channel = (id: string, tokenExpiration: Date | null, data = {}) => {
    channels[id] = { id, organizationId: 'org', tokenExpiration };
    runs[`refresh_${id}`] = run({ type: 'refreshTokenWorkflowV2', ...data });
  };

  it('starts the second version with the same numbers', async () => {
    channel('a', new Date(now + 5 * HOUR), { type: 'refreshTokenWorkflow' });
    await expect(restartRefreshes(deps())).resolves.toMatchObject({
      restarted: 1,
    });
    expect(start).toHaveBeenCalledExactlyOnceWith('refreshTokenWorkflowV2', {
      workflowId: 'refresh_a',
      taskQueue: 'main',
      workflowIdConflictPolicy: 'TERMINATE_EXISTING',
      args: [{ integrationId: 'a', organizationId: 'org' }],
    });
  });

  it('never touches a refresh that runs or is about to: the pair is spent once', async () => {
    channel('running', new Date(now + 5 * HOUR), { pendingActivities: [{}] });
    channel('soon', new Date(now + HOUR / 6));
    await expect(restartRefreshes(deps())).resolves.toMatchObject({
      restarted: 0,
      busy: 2,
    });
    expect(start).not.toHaveBeenCalled();
  });

  it('skips new runs, removed channels and other workflows', async () => {
    channel('new', new Date(now + 5 * HOUR), { startTime: new Date(now) });
    channel('gone', new Date(now + 5 * HOUR));
    delete channels.gone;
    runs.post_a = run();
    await expect(restartRefreshes(deps())).resolves.toMatchObject({
      restarted: 0,
      already: 1,
      missing: 1,
    });
  });

  it('a workflow that ends at once is fine: the channel needs no refresh', async () => {
    channel('a', null);
    onStart = (id) => (runs[id].status = 'COMPLETED');
    await expect(restartRefreshes(deps())).resolves.toMatchObject({
      restarted: 1,
    });
  });
});

describe('an installation with subscriptions', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    [{}, false],
    [{ BILLING_PROVIDER: ' ' }, false],
    [{ BILLING_PROVIDER: 'other' }, true],
    [{ STRIPE_PUBLISHABLE_KEY: 'pk' }, true],
    [{ STRIPE_SECRET_KEY: 'sk' }, true],
  ])('%j is told the way the application does', (env, expected) => {
    for (const name of [
      'BILLING_PROVIDER',
      'STRIPE_PUBLISHABLE_KEY',
      'STRIPE_SECRET_KEY',
    ]) {
      vi.stubEnv(name, (env as Record<string, string>)[name]);
    }
    expect(billingEnabled()).toBe(expected);
    expect(billingEnabled()).toBe(isBillingEnabled());
  });
});

describe('arguments', () => {
  it('has safe defaults', () => {
    expect(readArgs(['posts', '--before', '2026-12-10T10:00:00Z'])).toEqual({
      mode: 'posts',
      before: new Date('2026-12-10T10:00:00Z'),
      batch: 100,
      pause: 30,
      apply: false,
    });
  });

  it.each([
    [[]],
    [['posts']],
    [['all', '--before', '2026-12-10T10:00:00Z']],
    [['posts', '--before', '2026-12-10']],
    [['posts', '--before', '2999-01-10T10:00:00Z']],
    [['posts', '--before', '2026-12-10T10:00:00Z', '--batch', '0']],
  ])('refuses %j', (args) => {
    expect(() => readArgs(args)).toThrow();
  });
});
