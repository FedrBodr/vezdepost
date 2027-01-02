import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActivityFailure, ApplicationFailure } from '@temporalio/workflow';
import { RetryState } from '@temporalio/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withMediaSourceStream } from '@gitroom/helpers/utils/media.source';
import { startObjectStorage } from '@gitroom/helpers/utils/object.storage.test.server';
import { resolvePlatformCapabilityV2 } from '@gitroom/helpers/utils/platform.capability.resolver';
import { PostActivity } from '../../activities/post.activity';

const activities = vi.hoisted(
  () =>
    new Proxy({} as Record<string, any>, {
      get: (all, name: string) => (all[name] ??= vi.fn()),
    })
);

vi.mock('@temporalio/workflow', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  proxyActivities: () => activities,
  sleep: vi.fn(),
  defineSignal: (name: string) => name,
  setHandler: vi.fn(),
  startChild: vi.fn(),
}));

import { postWorkflowV112 } from './post.workflow.v1.1.2';

const link = (name: string) =>
  `https://app.example.test/uploads/2027/01/02/${name.repeat(32)}.jpg`;
const integration = {
  id: 'integration-1',
  internalId: 'channel',
  organizationId: 'org-1',
  providerIdentifier: 'telegram',
  name: 'Channel',
  token: 'token',
};
const post = (id: string) => ({
  id,
  organizationId: 'org-1',
  state: 'QUEUE',
  publishDate: new Date(0),
  content: '<p>Text</p>',
  settings: '{}',
  image: JSON.stringify([{ path: link('a') }, { path: link('b') }]),
  integration,
});

// The platform gets one file after another, as the providers do it
const send = async (platform: string[], posts: any[], read = drain) => {
  for (const { path } of posts[0].media) {
    await read(path);
    platform.push(path);
  }
  return [{ id: posts[0].id, postId: '77', releaseURL: 'url', status: 'ok' }];
};
const drain = (path: string) =>
  withMediaSourceStream(path, {}, async ({ stream }) => {
    for await (const chunk of stream) void chunk;
  });

describe('a file that cannot be read in the middle of a publication', () => {
  let uploads: string;
  let storage: Awaited<ReturnType<typeof startObjectStorage>>;
  let platform: string[];
  let provider: Record<string, any>;

  beforeEach(async () => {
    for (const name of Object.keys(activities)) activities[name].mockReset();
    uploads = mkdtempSync(join(tmpdir(), 'postiz-workflow-'));
    storage = await startObjectStorage();
    storage.configure();
    for (const name of ['a', 'b']) {
      storage.put(new URL(link(name)).pathname.slice(9), 'picture');
    }
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
    vi.stubEnv('BILLING_PROVIDER', '');
    vi.stubEnv('STRIPE_PUBLISHABLE_KEY', '');
    vi.stubEnv('STRIPE_SECRET_KEY', '');

    platform = [];
    provider = {
      editor: 'html',
      post: vi.fn((_id, _token, posts) => send(platform, posts)),
      comment: vi.fn((_id, _post, _last, _token, posts) =>
        send(platform, posts)
      ),
    };
    const activity = new PostActivity(
      {
        updateTags: async (_org: string, posts: any) => posts,
        updateMedia: async (_id: string, media: any[]) =>
          media.map((item) => ({ ...item, type: 'image' })),
      } as any,
      {} as any,
      {
        getSocialIntegration: () => provider,
        resolveCapabilitiesV2: async ({ media }: any) =>
          resolvePlatformCapabilityV2({
            identifier: 'telegram',
            settings: {},
            media,
          }),
      } as any,
      ...(Array(6).fill({}) as [any, any, any, any, any, any])
    );
    // what Temporal does with the error of an activity
    const run =
      (name: 'postSocialPending' | 'postComment') =>
      async (...args: any[]) => {
        try {
          return await (activity[name] as any)(...args);
        } catch (error) {
          throw new ActivityFailure(
            'Activity task failed',
            name,
            '1',
            RetryState.MAXIMUM_ATTEMPTS_REACHED,
            undefined,
            ApplicationFailure.fromError(error)
          );
        }
      };
    activities.getPost.mockResolvedValue(post('post-1'));
    activities.getPostsList.mockResolvedValue([post('post-1')]);
    activities.postSocialPending.mockImplementation(run('postSocialPending'));
    activities.postComment.mockImplementation(run('postComment'));
    activities.internalPlugs.mockResolvedValue([]);
    activities.globalPlugs.mockResolvedValue([]);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await storage.stop();
    rmSync(uploads, { recursive: true, force: true });
  });

  const publish = () =>
    postWorkflowV112({
      taskQueue: 'telegram',
      postId: 'post-1',
      organizationId: 'org-1',
    });
  const failSecondFile = (answer: 'refused' | 'broken') => {
    storage.state.intercept = (req, res) => {
      if (req.method !== 'GET' || !req.url!.includes('bbbb')) return false;
      if (answer === 'refused') res.writeHead(503).end();
      else {
        res.writeHead(200, { 'Content-Length': 7 });
        res.write('pic', () => res.destroy());
      }
      return true;
    };
  };
  const expectOneAttempt = () => {
    expect(activities.changeState).toHaveBeenCalledOnce();
    expect(activities.changeState).toHaveBeenCalledWith(
      'post-1',
      'ERROR',
      expect.anything(),
      expect.anything()
    );
    expect(activities.inAppNotification.mock.lastCall![2]).toMatch(
      /could not read a file.*may be out only in part.*check/i
    );
  };

  it.each(['refused', 'broken'] as const)(
    'publishes once and says that a part may be out: %s',
    async (answer) => {
      failSecondFile(answer);
      await publish();
      expect(provider.post).toHaveBeenCalledOnce();
      expect(platform).toEqual([link('a')]);
      expectOneAttempt();
    }
  );

  it('recognizes the failure inside of the error of an HTTP client', async () => {
    failSecondFile('broken');
    provider.post.mockImplementation((_id: any, _token: any, posts: any) =>
      send(platform, posts, (path) =>
        drain(path).catch((cause) => {
          throw new TypeError('fetch failed', { cause });
        })
      )
    );
    await publish();
    expect(provider.post).toHaveBeenCalledOnce();
    expectOneAttempt();
  });

  it('does not repeat a comment either', async () => {
    activities.isCommentable.mockResolvedValue(true);
    activities.getPostsList.mockResolvedValue([
      { ...post('post-1'), image: '[]' },
      post('comment-1'),
    ]);
    failSecondFile('refused');
    await publish();
    expect(provider.post).toHaveBeenCalledOnce();
    expect(provider.comment).toHaveBeenCalledOnce();
    expectOneAttempt();
  });
});
