import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { asyncLocalStorage } from '@temporalio/activity';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { readOrFetch } from '@gitroom/helpers/utils/read.or.fetch';
import { resolvePlatformCapabilityV2 } from '@gitroom/helpers/utils/platform.capability.resolver';
import { startObjectStorage } from '@gitroom/helpers/utils/object.storage.test.server';
import { PostActivity } from './post.activity';

const key = (extension: string) => `2027/01/02/${'0f'.repeat(16)}.${extension}`;
const link = (extension: string) =>
  `https://app.example.test/uploads/${key(extension)}`;

const integration = {
  id: 'integration-1',
  internalId: 'channel',
  token: 'token',
  providerIdentifier: 'telegram',
  organizationId: 'org-1',
} as any;

const storedPost = (extension: string) => ({
  id: 'post-1',
  state: 'QUEUE',
  publishDate: new Date(Date.now() + 60_000),
  content: '<p>Text</p>',
  settings: '{}',
  image: JSON.stringify([{ path: link(extension) }]),
  integration,
});

const realTimeout = setTimeout;

describe('publishing with files in two places', () => {
  let uploads: string;
  let storage: Awaited<ReturnType<typeof startObjectStorage>>;

  const harness = (convertToJPEG = false) => {
    const provider = {
      post: vi.fn().mockResolvedValue([]),
      comment: vi.fn().mockResolvedValue([]),
      editor: 'html',
      convertToJPEG,
    };
    const repository = {
      getPost: vi.fn(),
      updateImages: vi.fn(),
    };
    const service = new PostsService(
      repository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    vi.spyOn(service, 'updateTags').mockImplementation(
      async (_org: string, posts: any) => posts
    );
    const activity = new PostActivity(
      service,
      {} as any,
      {
        getSocialIntegration: () => provider,
        resolveCapabilitiesV2: async () =>
          resolvePlatformCapabilityV2({
            identifier: 'telegram',
            settings: {},
            media: [],
          }),
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    return { activity, provider, repository, service };
  };

  beforeEach(async () => {
    uploads = mkdtempSync(join(tmpdir(), 'postiz-activity-'));
    storage = await startObjectStorage();
    storage.configure();
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
    vi.stubEnv('BILLING_PROVIDER', '');
    vi.stubEnv('STRIPE_PUBLISHABLE_KEY', '');
    vi.stubEnv('STRIPE_SECRET_KEY', '');
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await storage.stop();
    rmSync(uploads, { recursive: true, force: true });
  });

  describe('getPostsList', () => {
    it.each([
      ['answers 503', () => storage.fail(503)],
      ['answers 403', () => storage.fail(403)],
      [
        'refuses the connection',
        () => vi.stubEnv('OBJECT_STORAGE_ENDPOINT', 'http://127.0.0.1:1'),
      ],
    ])('keeps the post when the storage %s', async (_name, prepare) => {
      const { activity, repository } = harness();
      repository.getPost.mockResolvedValue(storedPost('jpg'));
      prepare();
      await expect(activity.getPostsList('org-1', 'post-1')).resolves.toEqual([
        expect.objectContaining({ id: 'post-1' }),
      ]);
    });

    it('fails the post at once when the file is in neither place', async () => {
      const { activity, repository } = harness();
      repository.getPost.mockResolvedValue(storedPost('jpg'));
      await expect(
        activity.getPostsList('org-1', 'post-1')
      ).rejects.toMatchObject({
        type: 'publication_media_preflight',
        nonRetryable: true,
      });
    });
  });

  // Lets the clock run while the requests to the storage really happen
  const pass = async (seconds: number) => {
    for (let second = 0; second < seconds; second++) {
      await vi.advanceTimersByTimeAsync(1_000);
      await new Promise((done) => setImmediate(done));
    }
  };
  // The clock only moves until there is nothing to wait for: a request that is
  // on its way must not run into its deadline on a slow machine
  const passUntil = async (ready: () => boolean, publishing: Promise<any>) => {
    let settled = false;
    const settle = () => (settled = true);
    publishing.then(settle, settle);
    while (!ready() && !settled) {
      await vi.advanceTimersByTimeAsync(1_000);
      await new Promise((done) => realTimeout(done, 20));
    }
    return publishing;
  };
  const freezeTime = () =>
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });

  it('waits up to five minutes for the storage before the platform is called', async () => {
    const { activity, provider } = harness();
    storage.fail(503);
    freezeTime();
    const heartbeat = vi.fn();
    const settled = vi.fn();
    const publishing = activity
      .postSocial(integration, [storedPost('jpg') as any])
      .then(settled, settled);

    // the fake interval of the heartbeat ticks where the clock is moved
    await asyncLocalStorage.run({ info: {}, heartbeat } as any, () =>
      pass(280)
    );
    expect(settled).not.toHaveBeenCalled();
    expect(heartbeat.mock.calls.length).toBeGreaterThanOrEqual(18);

    await pass(40);
    await publishing;
    expect(settled).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'bad_body',
        nonRetryable: true,
        message: expect.stringMatching(/could not read the media/i),
      })
    );
    expect(provider.post).not.toHaveBeenCalled();
  });

  it('publishes once when the file comes back to the disk meanwhile', async () => {
    const { activity, provider } = harness();
    storage.fail(503);
    freezeTime();
    const publishing = activity.postSocial(integration, [
      storedPost('jpg') as any,
    ]);
    await pass(30);
    expect(provider.post).not.toHaveBeenCalled();
    mkdirSync(dirname(join(uploads, key('jpg'))), { recursive: true });
    writeFileSync(join(uploads, key('jpg')), 'picture');
    await passUntil(() => false, publishing);
    expect(provider.post).toHaveBeenCalledOnce();
  });

  it('does not wait for a file that is in neither place', async () => {
    const { activity, provider } = harness();
    await expect(
      activity.postSocial(integration, [storedPost('jpg') as any])
    ).rejects.toThrow(/invalid media source/i);
    expect(storage.requests).toHaveLength(1);
    expect(provider.post).not.toHaveBeenCalled();
  });

  it('makes a JPEG of a PNG that is only in the storage', async () => {
    const { activity, provider } = harness(true);
    storage.put(
      key('png'),
      await sharp({
        create: { width: 2, height: 2, channels: 3, background: 'red' },
      })
        .png()
        .toBuffer()
    );
    // the picture itself is refused for a while, its HEAD is not
    let refusals = 2;
    storage.state.intercept = (req, res) => {
      if (req.method !== 'GET' || !refusals) return false;
      refusals--;
      res.writeHead(500).end();
      return true;
    };
    freezeTime();
    const publishing = activity.postSocial(integration, [
      storedPost('png') as any,
    ]);
    const reads = () =>
      storage.requests.filter(({ method }) => method === 'GET').length;
    await passUntil(() => reads() > 2, publishing);
    const [{ media }] = provider.post.mock.calls[0][2];
    expect(media[0].path).toMatch(/\.jpg$/);
    vi.useRealTimers();
    expect(
      (await sharp(await readOrFetch(media[0].path)).metadata()).format
    ).toBe('jpeg');
  });
});
