import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@gitroom/helpers/utils/timer', () => ({
  timer: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@gitroom/helpers/utils/media.source', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  authorizeMediaSource: vi.fn(async () => undefined),
}));

import { PostActivity } from './post.activity';
import { authorizeMediaSource } from '@gitroom/helpers/utils/media.source';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { SocialAbstract } from '@gitroom/nestjs-libraries/integrations/social.abstract';

const APP = 'https://app.example.test';
const MEDIA = 'https://media.example.test';
const PHOTO = '/uploads/2027/01/02/photo.jpg';
const VIDEO = '/uploads/2027/01/02/clip.mp4';
const COVER = '/uploads/2027/01/02/cover.jpg';

/** Real services and providers; only the network and the database are fake. */
const createHarness = (identifier: string) => {
  const requests: string[] = [];
  vi.spyOn(SocialAbstract.prototype, 'fetch').mockImplementation((async (
    url: string,
    init: any = {}
  ) => {
    const body =
      init.body instanceof FormData
        ? JSON.stringify([...init.body.entries()])
        : String(init.body ?? '');
    requests.push(
      decodeURIComponent(url) + body + JSON.stringify(init.headers ?? {})
    );
    return {
      json: async () => ({
        id: '1',
        video_id: '1',
        upload_url: 'https://upload.example.test/',
        status: 'FINISHED',
        status_code: 'FINISHED',
      }),
    };
  }) as any);

  const integrationManager = new IntegrationManager();
  const repository = { updateImages: vi.fn() };
  const postsService = new PostsService(
    repository as any,
    integrationManager,
    {} as any,
    { getMediaById: async () => null } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );
  vi.spyOn(postsService, 'updateTags').mockImplementation(
    async (_orgId, posts) => posts as any
  );
  const activity = new PostActivity(
    postsService,
    {} as any,
    integrationManager,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );
  const integration = {
    id: 'integration-1',
    organizationId: 'org-1',
    providerIdentifier: identifier,
    internalId: '42',
    token: 'token',
    profile: 'profile',
  } as any;
  const post = (media: object[], settings: object = {}) =>
    ({
      id: 'post-1',
      content: '<p>Text</p>',
      image: JSON.stringify(media),
      settings: JSON.stringify(settings),
    } as any);
  return { activity, integration, post, repository, requests };
};

describe('media address for platforms that download files themselves', () => {
  beforeEach(() => {
    vi.stubEnv('BILLING_PROVIDER', '');
    vi.stubEnv('STRIPE_SECRET_KEY', '');
    vi.stubEnv('STRIPE_PUBLISHABLE_KEY', '');
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('UPLOAD_DIRECTORY', '/uploads');
    vi.stubEnv('FRONTEND_URL', APP);
    vi.stubEnv('META_MEDIA_ORIGIN', MEDIA);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.mocked(authorizeMediaSource).mockClear();
  });

  it.each([
    ['facebook', 'photo', PHOTO, {}],
    ['facebook', 'video', VIDEO, {}],
    ['facebook', 'photo story', PHOTO, { post_type: 'story' }],
    ['facebook', 'video story', VIDEO, { post_type: 'story' }],
    ['instagram', 'photo', PHOTO, { post_type: 'post' }],
    ['instagram-standalone', 'photo', PHOTO, { post_type: 'post' }],
    ['threads', 'photo', PHOTO, {}],
    ['threads', 'video', VIDEO, {}],
  ])('%s %s is downloaded from the media host', async (id, _, file, settings) => {
    const { activity, integration, post, repository, requests } =
      createHarness(id);

    await activity.postSocialPending(integration, [
      post([{ id: 'm', path: APP + file }], settings),
    ]);

    expect(requests.join('\n')).toContain(MEDIA + file);
    expect(requests.join('\n')).not.toContain(APP);
    // access is still checked on the address the app knows as its own
    expect(authorizeMediaSource).toHaveBeenCalledWith(APP + file);
    expect(repository.updateImages).not.toHaveBeenCalled();
  });

  it('sends the Reels cover from the media host', async () => {
    const { activity, integration, post, requests } =
      createHarness('instagram');

    await activity.postSocialPending(integration, [
      post([{ id: 'm', path: APP + VIDEO, thumbnail: APP + COVER }], {
        post_type: 'post',
      }),
    ]);

    expect(requests.join('\n')).toContain(`video_url=${MEDIA}${VIDEO}`);
    expect(requests.join('\n')).toContain(`cover_url=${MEDIA}${COVER}`);
  });

  it.each(['facebook', 'threads'])(
    '%s comment attachment comes from the media host',
    async (id) => {
      const { activity, integration, post, requests } = createHarness(id);

      await activity.postComment('1', undefined, integration, [
        post([{ id: 'm', path: APP + PHOTO }]),
      ]);

      expect(requests.join('\n')).toContain(MEDIA + PHOTO);
      expect(requests.join('\n')).not.toContain(APP);
    }
  );

  it.each([
    ['empty', ''],
    ['not a URL', 'media.example.test'],
    ['not https', 'http://media.example.test'],
  ])('keeps the app address when the setting is %s', async (_, value) => {
    vi.stubEnv('META_MEDIA_ORIGIN', value);
    const { activity, integration, post, requests } = createHarness('facebook');

    await activity.postSocialPending(integration, [
      post([{ id: 'm', path: APP + PHOTO }]),
    ]);

    expect(requests.join('\n')).toContain(APP + PHOTO);
  });

  it('ignores a trailing slash in the setting', async () => {
    vi.stubEnv('META_MEDIA_ORIGIN', `${MEDIA}/`);
    const { activity, integration, post, requests } = createHarness('facebook');

    await activity.postSocialPending(integration, [
      post([{ id: 'm', path: APP + PHOTO }]),
    ]);

    expect(requests.join('\n')).toContain(MEDIA + PHOTO);
  });

  it.each([
    'https://other.example.test/uploads/photo.jpg',
    `${APP}.evil.test/uploads/photo.jpg`,
    `${APP}/images/photo.jpg`,
  ])('leaves %s alone', async (path) => {
    const { activity, integration, post, requests } = createHarness('facebook');

    await activity.postSocialPending(integration, [post([{ id: 'm', path }])]);

    expect(requests.join('\n')).toContain(path);
    expect(requests.join('\n')).not.toContain(MEDIA);
  });

  it('is set for the Meta platforms only', () => {
    const withOrigin = new IntegrationManager()
      .getAllowedSocialsIntegrations()
      .filter((id) =>
        new IntegrationManager().getSocialIntegration(id).mediaOrigin?.()
      );

    expect(withOrigin.sort()).toEqual([
      'facebook',
      'instagram',
      'instagram-standalone',
      'threads',
    ]);
  });
});
