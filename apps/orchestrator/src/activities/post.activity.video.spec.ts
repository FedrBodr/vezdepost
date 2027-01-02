import { Readable } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const callTelegramApi = vi.hoisted(() => vi.fn());
vi.mock(
  '@gitroom/nestjs-libraries/integrations/social/telegram.rich.api',
  async (importOriginal) => ({
    ...(await importOriginal<any>()),
    callTelegramApi,
  })
);
vi.mock('axios', () => ({
  default: {
    post: vi.fn(async () => ({ data: { photo: 'p', server: 1, hash: 'h' } })),
  },
}));
vi.mock('@gitroom/helpers/utils/media.source', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  authorizeMediaSource: vi.fn(async () => undefined),
  getMediaSourceMetadata: vi.fn(async () => ({ size: 1 })),
  readMediaSourceBuffer: vi.fn(async () => Buffer.from('v')),
  withMediaSourceStream: vi.fn(async (path: string, _options, consume) =>
    consume({
      stream: Readable.from(['v']),
      size: 1,
      finalUrl: path,
      status: 200,
      headers: new Headers(),
      local: false,
    })
  ),
}));

import { PostActivity } from './post.activity';
import { PostsController } from '@gitroom/backend/api/routes/posts.controller';
import { IntegrationSchedulePostTool } from '@gitroom/nestjs-libraries/chat/tools/integration.schedule.post';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { MaxProvider } from '@gitroom/nestjs-libraries/integrations/social/max.provider';
import { TelegramProvider } from '@gitroom/nestjs-libraries/integrations/social/telegram.provider';
import { VkProvider } from '@gitroom/nestjs-libraries/integrations/social/vk.provider';
import { VkGroupProvider } from '@gitroom/nestjs-libraries/integrations/social/vk.group.provider';
import { QuickPostService } from '@gitroom/nestjs-libraries/quick-post/quick.post.service';

const VIDEO = 'https://media.example/clip.mp4';
const PHOTO = 'https://media.example/photo.jpg';

// The media library, quick posts and MCP send no `type`.
const untyped = (paths: string[]) =>
  paths.map((path, index) => ({ id: `media-${index}`, path }));

/** Real services and providers; only the network and the database are fake. */
const createHarness = (identifier: string) => {
  const sent: string[] = [];
  const bot = {
    sendVideo: vi.fn(async () => {
      sent.push('video');
      return { message_id: 1 };
    }),
    sendPhoto: vi.fn(async () => {
      sent.push('photo');
      return { message_id: 1 };
    }),
    sendMediaGroup: vi.fn(async (_chat: string, group: any[]) => {
      sent.push(...group.map(({ type }) => type));
      return [{ message_id: 1 }];
    }),
  };
  callTelegramApi.mockImplementation(async () => {
    sent.push('photo');
    return { message_id: 1 };
  });
  const maxApi = {
    uploadVideo: async () => ({ toJson: () => ({ type: 'video' }) }),
    uploadImage: async () => ({ toJson: () => ({ type: 'photo' }) }),
    raw: {
      post: async (_method: string, { body }: any) => {
        sent.push(...body.attachments.map(({ type }: any) => type));
        return { message: { body: { mid: 'mid.1' } } };
      },
    },
  };
  const vkFetch = async (url: string, init: any) => {
    const method = url.split('/method/')[1].split('?')[0];
    if (method === 'wall.post') {
      sent.push(
        ...String(init.body.get('attachments'))
          .split(',')
          .map((attachment) => attachment.replace(/[-\d_]+$/, ''))
      );
    }
    const responses: Record<string, unknown> = {
      'video.save': { upload_url: 'https://up.example/v', video_id: 9 },
      'photos.getWallUploadServer': { upload_url: 'https://up.example/p' },
      'photos.saveWallPhoto': [{ id: 5, owner_id: -123 }],
      'wall.post': { post_id: 7 },
    };
    return { json: async () => ({ response: responses[method] }) };
  };
  const provider: any = {
    telegram: () => new TelegramProvider(bot as any),
    vk: () => new VkProvider(),
    'vk-group': () => new VkGroupProvider(),
    max: () => new MaxProvider(maxApi as any),
  }[identifier]!();
  if (identifier.startsWith('vk')) {
    vi.spyOn(provider, 'fetch').mockImplementation(vkFetch as any);
  }

  const manager = new IntegrationManager();
  vi.spyOn(manager, 'getSocialIntegration').mockReturnValue(provider);
  const integration = {
    id: 'integration-1',
    name: 'Channel',
    providerIdentifier: identifier,
    internalId: identifier === 'vk-group' ? '-123' : '123',
    token: '321',
    organizationId: 'org-1',
    additionalSettings: '[]',
  } as any;
  const integrationService = {
    getIntegrationById: async () => integration,
    getIntegrationsList: async () => [integration],
  } as any;
  const createOrUpdatePost = vi.fn(async () => ({
    posts: [{ id: 'post-1', state: 'QUEUE' }],
  }));
  const posts = new PostsService(
    {
      createOrUpdatePost,
      getPostById: async () => null,
      updateImages: async () => undefined,
    } as any,
    manager,
    integrationService,
    { getMediaById: async () => null } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );
  vi.spyOn(posts as any, 'startWorkflow').mockResolvedValue(undefined);
  vi.spyOn(posts as any, 'detachStaleAnchors').mockResolvedValue(undefined);
  vi.spyOn(posts, 'updateTags').mockImplementation(
    async (_org: string, list: any) => list
  );

  return {
    sent,
    createOrUpdatePost,
    editor: (paths: string[]) =>
      new PostsController(posts, {} as any, {} as any).createPost(
        { id: 'org-1' } as any,
        {
          type: 'schedule',
          date: '2030-01-01T10:00:00',
          shortLink: false,
          tags: [],
          posts: [
            {
              integration: { id: integration.id },
              group: 'group-1',
              settings: { __type: identifier },
              value: [
                {
                  id: '',
                  content: '<p>x</p>',
                  delay: 0,
                  image: untyped(paths),
                },
              ],
            },
          ],
        }
      ),
    // The phone version and the chat assistant
    quick: (paths: string[]) =>
      new QuickPostService({ postsService: posts, integrationService }).publish(
        'org-1',
        {
          text: 'x',
          media: untyped(paths),
          integrationIds: [integration.id],
          schedule: { type: 'now' },
        },
        'WEB'
      ),
    mcp: (paths: string[]) =>
      (
        new IntegrationSchedulePostTool(posts, integrationService).run() as any
      ).execute(
        {
          socialPost: [
            {
              integrationId: integration.id,
              isPremium: false,
              date: '2030-01-01T10:00:00Z',
              shortLink: false,
              type: 'schedule',
              settings: [],
              postsAndComments: [{ content: '<p>x</p>', attachments: paths }],
            },
          ],
        },
        {
          requestContext: {
            get: () => JSON.stringify({ id: 'org-1' }),
            set: () => undefined,
          },
        }
      ),
    queue: (paths: string[]) =>
      new PostActivity(
        posts,
        {} as any,
        manager,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any
      ).postSocial(integration, [
        {
          id: 'post-1',
          content: '<p>x</p>',
          settings: '{}',
          image: JSON.stringify(untyped(paths)),
        } as any,
      ]),
  };
};

beforeEach(() => {
  vi.stubEnv('BILLING_PROVIDER', '');
  vi.stubEnv('STRIPE_PUBLISHABLE_KEY', '');
  vi.stubEnv('STRIPE_SECRET_KEY', '');
  vi.stubEnv('TELEGRAM_TOKEN', 'test-token');
  vi.stubEnv('FRONTEND_URL', 'https://app.example');
  vi.stubEnv('RESTRICT_UPLOAD_DOMAINS', '');
});
afterEach(() => vi.unstubAllEnvs());

describe.each(['telegram', 'vk', 'vk-group', 'max'])(
  'media without a type on %s',
  (identifier) => {
    it.each([
      ['an MP4', [VIDEO], ['video']],
      ['an MP4 with a photo', [VIDEO, PHOTO], ['video', 'photo']],
      ['a photo', [PHOTO], ['photo']],
    ])('saves and publishes %s', async (_label, paths, kinds) => {
      for (const path of ['editor', 'quick', 'mcp'] as const) {
        const harness = createHarness(identifier);
        const result: any = await harness[path](paths);
        expect(result?.failed ?? [], path).toEqual([]);
        expect(result?.errors, path).toBeUndefined();
        expect(harness.createOrUpdatePost, path).toHaveBeenCalledTimes(1);
      }

      const harness = createHarness(identifier);
      await expect(harness.queue(paths)).resolves.toMatchObject([
        { id: 'post-1', status: 'completed' },
      ]);
      expect(harness.sent).toEqual(kinds);
    });
  }
);

it('words the VK community media limit in Russian', async () => {
  const { quick } = createHarness('vk-group');

  expect(
    (await quick(Array.from({ length: 11 }, () => PHOTO))).failed[0].error
  ).toBe(
    '«ВКонтакте (сообщество)» принимает не больше 10 фотографий и видео в одном посте.'
  );
});
