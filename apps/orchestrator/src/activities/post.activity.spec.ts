import axios from 'axios';
import { Readable } from 'stream';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { VkGroupProvider } from '@gitroom/nestjs-libraries/integrations/social/vk.group.provider';
import {
  authorizeMediaSource,
  withMediaSourceStream,
} from '@gitroom/helpers/utils/media.source';
import { PostActivity } from './post.activity';

vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

// VK photo upload retries wait between attempts (b224f3bd); no real waiting here
vi.mock('@gitroom/helpers/utils/timer', () => ({
  timer: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@gitroom/helpers/utils/media.source', async (importOriginal) => ({
  ...(await importOriginal()),
  authorizeMediaSource: vi.fn(),
  withMediaSourceStream: vi.fn(),
}));

const userOAuthToken = 'vk-user-oauth-token';
const integration = {
  id: 'integration-1',
  organizationId: 'org-1',
  providerIdentifier: 'vk-group',
  internalId: '-123',
  token: userOAuthToken,
} as any;

const response = (body: unknown) =>
  Promise.resolve({ json: async () => body } as Response);

const storedPost = (id: string, mediaIds: string[]) =>
  ({
    id,
    content: `Stored post ${id}`,
    image: JSON.stringify(mediaIds.map((mediaId) => ({ id: mediaId }))),
    settings: '{}',
  } as any);

function createHarness({
  storedMedia,
  uploadFailure = false,
  saveFailure = false,
  savedOwnerId = '-123',
}: {
  storedMedia: Record<string, { id: string; path: string; type: string }>;
  uploadFailure?: boolean;
  saveFailure?: boolean;
  savedOwnerId?: string;
}) {
  const events: string[] = [];
  let uploadServerIndex = 0;
  const provider = new VkGroupProvider();
  const fetchMock = vi
    .spyOn(provider, 'fetch')
    .mockImplementation((url, options) => {
      const method = url.split('/method/')[1];
      events.push(method);

      if (method === 'photos.getWallUploadServer') {
        return response({
          response: {
            upload_url: `https://upload.example/photo-${uploadServerIndex++}`,
          },
        });
      }
      if (method === 'photos.saveWallPhoto') {
        if (saveFailure) {
          return response({
            error: { error_code: 100, error_msg: 'invalid upload' },
          });
        }
        const body = options?.body as FormData;
        const mediaIndex = Number(String(body.get('photo')).split('-').at(-1));
        return response({
          response: [{ owner_id: savedOwnerId, id: 456 + mediaIndex }],
        });
      }
      if (method === 'wall.post') {
        return response({ response: { post_id: 789 } });
      }
      throw new Error(`Unexpected VK method ${method}`);
    });

  let multipartIndex = 0;
  vi.mocked(axios.post).mockImplementation(async () => {
    events.push('multipart upload');
    if (uploadFailure) {
      throw new Error('upload failed');
    }
    return {
      data: {
        photo: `uploaded-photo-${multipartIndex++}`,
        server: 321,
        hash: 'upload-hash',
      },
    };
  });

  const repository = { updateImages: vi.fn() };
  const mediaService = {
    getMediaById: vi.fn(async (id: string) => storedMedia[id]),
  };
  const integrationManager = new IntegrationManager();
  vi.spyOn(integrationManager, 'getSocialIntegration').mockReturnValue(
    provider
  );
  const postsService = new PostsService(
    repository as any,
    integrationManager,
    {} as any,
    mediaService as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );
  const activity = new PostActivity(
    postsService,
    {} as any,
    integrationManager as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );

  return {
    activity,
    events,
    fetchMock,
    mediaService,
    repository,
  };
}

async function expectNoWallPost(
  request: Promise<unknown>,
  fetchMock: MockInstance<VkGroupProvider['fetch']>,
  message: string
) {
  await expect(request).rejects.toThrow(message);
  expect(
    fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith('/method/wall.post')
    )
  ).toHaveLength(0);
}

describe('PostActivity VK Group OAuth publishing', () => {
  const stripeSecretKey = process.env.STRIPE_SECRET_KEY;

  beforeEach(() => {
    delete process.env.STRIPE_SECRET_KEY;
    vi.clearAllMocks();
    vi.mocked(axios.post).mockReset();
    vi.mocked(authorizeMediaSource).mockResolvedValue(undefined);
    vi.mocked(withMediaSourceStream).mockImplementation(
      async (path, _options, consume) =>
        consume({
          stream: Readable.from(['stored-image']),
          size: 12,
          finalUrl: path,
          status: 200,
          headers: new Headers(),
          local: false,
        })
    );
  });

  afterEach(() => {
    if (stripeSecretKey === undefined) {
      delete process.env.STRIPE_SECRET_KEY;
    } else {
      process.env.STRIPE_SECRET_KEY = stripeSecretKey;
    }
  });

  it('publishes stored media with the user token through the exact VK photo sequence', async () => {
    const media = {
      id: 'stored-photo',
      path: 'https://media.example/stored-photo.jpg',
      type: 'image',
    };
    const { activity, events, fetchMock, mediaService, repository } =
      createHarness({ storedMedia: { [media.id]: media } });

    await expect(
      activity.postSocial(integration, [storedPost('post-1', [media.id])])
    ).resolves.toEqual([
      {
        id: 'post-1',
        postId: '789',
        releaseURL: 'https://vk.com/wall-123_789',
        status: 'completed',
      },
    ]);

    expect(events).toEqual([
      'photos.getWallUploadServer',
      'multipart upload',
      'photos.saveWallPhoto',
      'wall.post',
    ]);
    expect(mediaService.getMediaById).toHaveBeenCalledWith(media.id);
    expect(repository.updateImages).not.toHaveBeenCalled();
    for (const [, options] of fetchMock.mock.calls) {
      expect((options?.body as FormData).get('access_token')).toBe(
        userOAuthToken
      );
    }
    const wallBody = fetchMock.mock.calls.at(-1)?.[1]?.body as FormData;
    expect(wallBody.get('owner_id')).toBe('-123');
    expect(wallBody.get('from_group')).toBe('1');
    expect(wallBody.get('attachments')).toBe('photo-123_456');
  });

  it('publishes a link with its text as "text — address" on the community wall', async () => {
    const { activity, fetchMock } = createHarness({ storedMedia: {} });

    await activity.postSocial(integration, [
      {
        ...storedPost('post-link', []),
        content:
          '<p>Read <a href="https://example.com/guide">our guide</a> at ' +
          '<a href="https://vezdepost.ru">vezdepost.ru</a></p>',
      },
    ]);

    const wallBody = fetchMock.mock.calls.at(-1)?.[1]?.body as FormData;
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toMatch(/wall\.post$/);
    expect(wallBody.get('message')).toBe(
      'Read our guide — https://example.com/guide at https://vezdepost.ru'
    );
  });

  it('runs each stored photograph through the exact serial VK sequence', async () => {
    const storedMedia = Object.fromEntries(
      [0, 1].map((index) => [
        `stored-photo-${index}`,
        {
          id: `stored-photo-${index}`,
          path: `https://media.example/stored-photo-${index}.jpg`,
          type: 'image',
        },
      ])
    );
    const { activity, events, fetchMock, repository } = createHarness({
      storedMedia,
    });

    await expect(
      activity.postSocial(integration, [
        storedPost('post-1', ['stored-photo-0', 'stored-photo-1']),
      ])
    ).resolves.toEqual([
      expect.objectContaining({ releaseURL: 'https://vk.com/wall-123_789' }),
    ]);
    expect(events).toEqual([
      'photos.getWallUploadServer',
      'multipart upload',
      'photos.saveWallPhoto',
      'photos.getWallUploadServer',
      'multipart upload',
      'photos.saveWallPhoto',
      'wall.post',
    ]);
    expect(withMediaSourceStream).toHaveBeenNthCalledWith(
      1,
      storedMedia['stored-photo-0'].path,
      expect.any(Object),
      expect.any(Function)
    );
    expect(withMediaSourceStream).toHaveBeenNthCalledWith(
      2,
      storedMedia['stored-photo-1'].path,
      expect.any(Object),
      expect.any(Function)
    );
    expect(repository.updateImages).not.toHaveBeenCalled();
    const wallCall = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith('/method/wall.post')
    );
    const wallBody = wallCall?.[1]?.body as FormData;
    expect(wallBody.get('attachments')).toBe('photo-123_456,photo-123_457');
  });

  it('does not call wall.post for a stored invalid media type', async () => {
    const media = {
      id: 'stored-video',
      path: 'https://media.example/stored-video.mp4',
      type: 'video',
    };
    const { activity, fetchMock } = createHarness({
      storedMedia: { [media.id]: media },
    });

    await expectNoWallPost(
      activity.postSocial(integration, [storedPost('post-1', [media.id])]),
      fetchMock,
      'Attached media does not match the post variant requirements.'
    );
  });

  it('does not call wall.post when a stored comment has media', async () => {
    const media = {
      id: 'comment-photo',
      path: 'https://media.example/comment-photo.jpg',
      type: 'image',
    };
    const { activity, fetchMock } = createHarness({
      storedMedia: { [media.id]: media },
    });

    await expectNoWallPost(
      activity.postSocial(integration, [
        storedPost('post-1', []),
        storedPost('comment-1', [media.id]),
      ]),
      fetchMock,
      'VK Group supports photographs and MP4 videos only'
    );
  });

  it('does not call wall.post for more than ten stored images', async () => {
    const storedMedia = Object.fromEntries(
      Array.from({ length: 11 }, (_, index) => [
        `stored-photo-${index}`,
        {
          id: `stored-photo-${index}`,
          path: `https://media.example/stored-photo-${index}.jpg`,
          type: 'image',
        },
      ])
    );
    const { activity, fetchMock } = createHarness({ storedMedia });

    await expectNoWallPost(
      activity.postSocial(integration, [
        storedPost('post-1', Object.keys(storedMedia)),
      ]),
      fetchMock,
      'Attached media does not match the post variant requirements.'
    );
  });

  it('does not touch sibling media or wall.post after a multipart upload failure', async () => {
    const storedMedia = Object.fromEntries(
      [0, 1].map((index) => [
        `stored-photo-${index}`,
        {
          id: `stored-photo-${index}`,
          path: `https://media.example/stored-photo-${index}.jpg`,
          type: 'image',
        },
      ])
    );
    const { activity, events, fetchMock } = createHarness({
      storedMedia,
      uploadFailure: true,
    });

    await expectNoWallPost(
      activity.postSocial(integration, [
        storedPost('post-1', ['stored-photo-0', 'stored-photo-1']),
      ]),
      fetchMock,
      'VK Group photo upload failed'
    );
    // every attempt (1 + 5 retries) asks for a fresh upload URL for the same
    // photo; the sibling photo is never opened
    const attempt = ['photos.getWallUploadServer', 'multipart upload'];
    expect(events).toEqual(Array(6).fill(attempt).flat());
    expect(axios.post).toHaveBeenCalledTimes(6);
    expect(withMediaSourceStream).toHaveBeenCalledTimes(6);
    for (const [source] of vi.mocked(withMediaSourceStream).mock.calls) {
      expect(JSON.stringify(source)).not.toContain('stored-photo-1');
    }
  });

  it('does not call wall.post after photos.saveWallPhoto fails', async () => {
    const media = {
      id: 'stored-photo',
      path: 'https://media.example/stored-photo.jpg',
      type: 'image',
    };
    const { activity, events, fetchMock } = createHarness({
      storedMedia: { [media.id]: media },
      saveFailure: true,
    });

    await expectNoWallPost(
      activity.postSocial(integration, [storedPost('post-1', [media.id])]),
      fetchMock,
      'VK photos.saveWallPhoto failed with error 100'
    );
    expect(events).toEqual([
      'photos.getWallUploadServer',
      'multipart upload',
      'photos.saveWallPhoto',
    ]);
  });

  it('publishes a stored photo saved for the OAuth user to the community wall', async () => {
    const media = {
      id: 'stored-photo',
      path: 'https://media.example/stored-photo.jpg',
      type: 'image',
    };
    const { activity, fetchMock } = createHarness({
      storedMedia: { [media.id]: media },
      savedOwnerId: '456',
    });

    await expect(
      activity.postSocial(integration, [storedPost('post-1', [media.id])])
    ).resolves.toEqual([expect.objectContaining({ status: 'completed' })]);
    const wallCall = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith('/method/wall.post')
    );
    const wallBody = wallCall?.[1]?.body as FormData;
    expect(wallBody.get('owner_id')).toBe('-123');
    expect(wallBody.get('from_group')).toBe('1');
    expect(wallBody.get('attachments')).toBe('photo456_456');
  });
});

describe('PostActivity.refreshTokenWithCause', () => {
  it('refreshes from the latest stored tokens, not the workflow snapshot', async () => {
    const refreshIntegrationService = {
      refresh: vi.fn(),
      refreshFromLatest: vi
        .fn()
        .mockResolvedValue({ accessToken: 'rotated-access' }),
      setBetweenSteps: vi.fn(),
    };
    const activity = new PostActivity(
      {} as never,
      {} as never,
      { getSocialIntegration: vi.fn().mockReturnValue({}) } as never,
      {} as never,
      refreshIntegrationService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );

    await expect(
      activity.refreshTokenWithCause(integration, 'VK error 5')
    ).resolves.toEqual({ accessToken: 'rotated-access' });
    expect(refreshIntegrationService.refreshFromLatest).toHaveBeenCalledWith(
      integration,
      'VK error 5'
    );
    expect(refreshIntegrationService.refresh).not.toHaveBeenCalled();
  });
});
