import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const originalEnv = { ...process.env };

const jsonResponse = (body: unknown) =>
  ({
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response);

vi.mock(
  '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface',
  () => ({})
);
vi.mock('@gitroom/nestjs-libraries/services/make.is', () => ({
  makeId: vi.fn(() => 'id'),
}));
vi.mock('@gitroom/helpers/utils/read.or.fetch', () => ({
  readOrFetch: vi.fn(),
}));
vi.mock('@gitroom/helpers/utils/has.extension', () => ({
  hasExtension: vi.fn(() => false),
}));
vi.mock('@gitroom/helpers/utils/timer', () => ({
  timer: vi.fn(),
}));
vi.mock('@gitroom/nestjs-libraries/integrations/social.abstract', () => ({
  BadBody: class extends Error {},
  SocialAbstract: class {
    assetBoolean(value: unknown) {
      return value === true || value === 'true';
    }

    checkScopes() {
      return undefined;
    }
  },
}));
vi.mock('@gitroom/helpers/decorators/post.plug', () => ({
  PostPlug: () => () => undefined,
}));
vi.mock(
  '@gitroom/nestjs-libraries/dtos/posts/providers-settings/linkedin.dto',
  () => ({ LinkedinDto: class {} })
);
vi.mock('@gitroom/nestjs-libraries/chat/rules.description.decorator', () => ({
  Rules: () => () => undefined,
}));

import {
  LINKEDIN_API_VERSION,
  LINKEDIN_COMMENTS_API_VERSION,
  LinkedinProvider,
} from './linkedin.provider';
import { resolvePlatformCapabilityV2 } from '@gitroom/helpers/utils/platform.capability.resolver';
import { analyzePlatformContentV2 } from '@gitroom/helpers/utils/platform.content.analysis';

beforeEach(() => {
  vi.restoreAllMocks();
  process.env = {
    ...originalEnv,
    FRONTEND_URL: 'https://app.vezdepost.ru',
    LINKEDIN_CLIENT_ID: 'linkedin-client-id',
    LINKEDIN_CLIENT_SECRET: 'linkedin-client-secret',
  };
});

afterEach(() => {
  process.env = { ...originalEnv };
  vi.unstubAllGlobals();
});

const image = (name: string) => ({
  id: name,
  path: `https://cdn.test/${name}.jpg`,
  type: 'image' as const,
});

const video = {
  id: 'video',
  path: 'https://cdn.test/video.mp4',
  type: 'video' as const,
};

const details = (
  media: Array<ReturnType<typeof image> | typeof video>,
  postAsCarousel: boolean
) => [
  {
    id: 'post-1',
    message: 'LinkedIn post',
    media,
    settings: {
      post_as_images_carousel: postAsCarousel,
    },
  } as any,
];

const prepareProvider = () => {
  const provider = new LinkedinProvider();
  const converted = details([image('carousel')], true);
  const convertImagesToPdfCarousel = vi
    .spyOn(provider as any, 'convertImagesToPdfCarousel')
    .mockResolvedValue(converted);
  const processMediaForPosts = vi
    .spyOn(provider as any, 'processMediaForPosts')
    .mockResolvedValue({
      mediaUploads: { 'post-1': ['asset-1'] },
      poll: [],
      graceChecks: 0,
    });
  const createMainPost = vi
    .spyOn(provider as any, 'createMainPost')
    .mockResolvedValue('urn:li:share:1');

  return {
    provider,
    converted,
    convertImagesToPdfCarousel,
    processMediaForPosts,
    createMainPost,
  };
};

describe('LinkedinProvider carousel fallback', () => {
  const pending = async (
    setup: ReturnType<typeof prepareProvider>,
    postDetails: any[]
  ) => {
    const [response] = await setup.provider.postPending(
      'person-1',
      'token',
      postDetails,
      {} as any,
      'personal'
    );
    return response.pendingData as any;
  };

  it('converts two images and publishes them as a PDF carousel', async () => {
    const setup = prepareProvider();
    const postDetails = details([image('one'), image('two')], true);

    const pendingData = await pending(setup, postDetails);

    expect(setup.convertImagesToPdfCarousel).toHaveBeenCalledWith(
      postDetails,
      postDetails[0]
    );
    expect(setup.processMediaForPosts).toHaveBeenCalledWith(
      [setup.converted[0]],
      'token',
      'person-1',
      'personal'
    );
    expect(pendingData).toMatchObject({ isPdf: true, mediaIds: ['asset-1'] });

    await setup.provider.finalizePost(
      'token',
      { ...pendingData, attempting: true, confirmed: true },
      {} as any
    );
    expect(setup.createMainPost).toHaveBeenCalledWith(
      'person-1',
      'token',
      setup.converted[0].message,
      ['asset-1'],
      'personal',
      true,
      'slides'
    );
  });

  it.each([
    ['one image', [image('one')]],
    ['one video', [video]],
    ['no media', []],
  ])(
    'publishes %s as a regular post when carousel is requested',
    async (_name, media) => {
      const setup = prepareProvider();
      const postDetails = details(media as any, true);

      const pendingData = await pending(setup, postDetails);

      expect(setup.convertImagesToPdfCarousel).not.toHaveBeenCalled();
      expect(setup.processMediaForPosts).toHaveBeenCalledWith(
        [postDetails[0]],
        'token',
        'person-1',
        'personal'
      );
      expect(pendingData.isPdf).toBe(false);
    }
  );

  it('preserves an explicit carousel opt-out for multiple images', async () => {
    const setup = prepareProvider();
    const postDetails = details([image('one'), image('two')], false);

    const pendingData = await pending(setup, postDetails);

    expect(setup.convertImagesToPdfCarousel).not.toHaveBeenCalled();
    expect(pendingData.isPdf).toBe(false);
  });

  it.each([
    { name: 'one image', media: [image('one')] },
    { name: 'one video', media: [video] },
    { name: 'no media', media: [] },
  ])('accepts $name and relies on regular-post fallback', async ({ media }) => {
    const provider = new LinkedinProvider();

    await expect(
      provider.checkValidity([media as any], {
        post_as_images_carousel: true,
      })
    ).resolves.toBe(true);
  });

  it('keeps rejecting multiple attachments when one is a video', async () => {
    const provider = new LinkedinProvider();
    const media = [video, image('one')];
    const capability = resolvePlatformCapabilityV2({
      identifier: 'linkedin',
      settings: {},
      media: media.map(({ type }) => ({ type })),
    });
    const analysis = analyzePlatformContentV2({
      canonicalHtml: '<p>LinkedIn post</p>',
      settings: {},
      media: media.map(({ type }) => ({ type })),
      capability,
    });

    await expect(
      provider.checkValidity([media as any], {
        post_as_images_carousel: true,
      })
    ).resolves.toBe('Can have maximum 1 media when selecting a video.');
    expect(analysis.blocking).toBe(true);
    expect(analysis.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'unsupported-media' })
    );
  });
});

describe('LinkedinProvider API version', () => {
  const prepareFetch = (body: unknown) => {
    const provider = new LinkedinProvider();
    const fetchMock = vi.fn().mockResolvedValue({
      status: 201,
      headers: new Headers({ 'x-restli-id': 'urn:li:share:1', etag: 'etag-1' }),
      json: async () => body,
    });
    (provider as any).fetch = fetchMock;
    const versions = () =>
      fetchMock.mock.calls.map(([url, options]) => [
        url,
        options.headers['LinkedIn-Version'],
      ]);
    return { provider, versions };
  };

  it('uses a version LinkedIn serves after January 15, 2027', () => {
    expect(LINKEDIN_API_VERSION).toBe('202611');
  });

  it('creates a post and reads media status on the current version', async () => {
    const { provider, versions } = prepareFetch({ status: 'AVAILABLE' });

    await (provider as any).createMainPost(
      'person-1',
      'token',
      'LinkedIn post',
      [],
      'personal',
      false
    );
    await (provider as any).mediaProcessingStatus(
      'token',
      'urn:li:video:1',
      'videos'
    );

    expect(versions()).toEqual([
      ['https://api.linkedin.com/rest/posts', LINKEDIN_API_VERSION],
      [
        'https://api.linkedin.com/rest/videos/urn%3Ali%3Avideo%3A1',
        LINKEDIN_API_VERSION,
      ],
    ]);
  });

  it('uploads an image on the current version', async () => {
    const { provider, versions } = prepareFetch({
      value: {
        uploadUrl: 'https://upload.test/image',
        image: 'urn:li:image:1',
      },
    });

    await (provider as any).uploadPicture(
      'image.jpg',
      'token',
      'person-1',
      Buffer.from('image')
    );

    expect(versions()).toEqual([
      [
        'https://api.linkedin.com/rest/images?action=initializeUpload',
        LINKEDIN_API_VERSION,
      ],
      ['https://upload.test/image', LINKEDIN_API_VERSION],
    ]);
  });

  it('keeps comments on their own version', async () => {
    const { provider, versions } = prepareFetch({ object: 'urn:li:share:1' });

    await (provider as any).createCommentPost(
      'person-1',
      'token',
      { message: 'comment' },
      'urn:li:share:1',
      'personal'
    );

    expect(versions()).toEqual([
      [
        'https://api.linkedin.com/rest/socialActions/urn%3Ali%3Ashare%3A1/comments',
        LINKEDIN_COMMENTS_API_VERSION,
      ],
    ]);
  });
});

describe('LinkedinProvider personal OAuth configuration', () => {
  it('generates an interactive authorization URL with only personal scopes', async () => {
    const { url } = await new LinkedinProvider().generateAuthUrl();
    const parsed = new URL(url);

    expect(parsed.origin + parsed.pathname).toBe(
      'https://www.linkedin.com/oauth/v2/authorization'
    );
    expect(parsed.searchParams.get('client_id')).toBe('linkedin-client-id');
    expect(parsed.searchParams.get('redirect_uri')).toBe(
      'https://app.vezdepost.ru/integrations/social/linkedin'
    );
    expect(parsed.searchParams.get('scope')?.split(' ')).toEqual([
      'openid',
      'profile',
      'w_member_social',
    ]);
    expect(parsed.searchParams.has('prompt')).toBe(false);
  });

  it('fails locally when the Client ID is missing', async () => {
    delete process.env.LINKEDIN_CLIENT_ID;

    await expect(new LinkedinProvider().generateAuthUrl()).rejects.toThrow(
      'LINKEDIN_CLIENT_ID is not configured'
    );
  });

  it('fails locally when the Client Secret is missing', async () => {
    delete process.env.LINKEDIN_CLIENT_SECRET;

    await expect(new LinkedinProvider().generateAuthUrl()).rejects.toThrow(
      'LINKEDIN_CLIENT_SECRET is not configured'
    );
  });

  it('authenticates with OIDC userinfo and does not request the legacy profile', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          access_token: 'access-token',
          refresh_token: 'refresh-token',
          expires_in: 3600,
          scope: 'openid profile w_member_social',
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          sub: 'person-1',
          name: 'Personal Profile',
          picture: 'https://cdn.test/profile.jpg',
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new LinkedinProvider().authenticate({
        code: 'authorization-code',
        codeVerifier: 'unused-code-verifier',
      })
    ).resolves.toEqual({
      id: 'person-1',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      expiresIn: 3600,
      name: 'Personal Profile',
      picture: 'https://cdn.test/profile.jpg',
      username: '',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      'https://www.linkedin.com/oauth/v2/accessToken',
      'https://api.linkedin.com/v2/userinfo',
    ]);
  });

  it('refreshes identity through OIDC userinfo without requesting /v2/me', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          access_token: 'new-access-token',
          refresh_token: 'new-refresh-token',
          expires_in: 7200,
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          sub: 'person-1',
          name: 'Personal Profile',
          picture: 'https://cdn.test/profile.jpg',
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new LinkedinProvider().refreshToken('old-refresh-token')
    ).resolves.toEqual({
      id: 'person-1',
      accessToken: 'new-access-token',
      refreshToken: 'new-refresh-token',
      expiresIn: 7200,
      name: 'Personal Profile',
      picture: 'https://cdn.test/profile.jpg',
      username: '',
    });

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      'https://www.linkedin.com/oauth/v2/accessToken',
      'https://api.linkedin.com/v2/userinfo',
    ]);
  });
});
