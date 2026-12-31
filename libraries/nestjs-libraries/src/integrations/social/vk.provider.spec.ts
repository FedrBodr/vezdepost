import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { BadBody, RefreshToken } from '../social.abstract';
import { timer } from '@gitroom/helpers/utils/timer';
import { VkProvider } from './vk.provider';

vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock('@gitroom/helpers/utils/timer', () => ({
  timer: vi.fn(async () => undefined),
}));

vi.mock('@gitroom/helpers/utils/media.source', async (importOriginal) => ({
  ...(await importOriginal()),
  withMediaSourceStream: vi.fn(
    async (
      path: string,
      _options: unknown,
      consume: (source: unknown) => Promise<unknown>
    ) => {
      const response = await axios.get(path, { responseType: 'stream' });
      return consume({
        stream: response.data,
        size: undefined,
        finalUrl: path,
        status: 200,
        headers: new Headers(),
        local: false,
      });
    }
  ),
}));

class TestVkProvider extends VkProvider {
  upload(userId: string, accessToken: string, post: any) {
    return this.uploadMedia(userId, accessToken, post);
  }
}

const accessToken = 'vk-personal-secret-token';
const mediaUrl = 'https://media.example/private-photo.jpg';
const videoUrl = 'https://media.example/private-video.mp4';
const uploadUrl = 'https://upload.example/private-upload';
const response = (body: unknown) => ({ json: async () => body } as Response);

const textPost = {
  id: 'postiz-post',
  message: 'Hello VK',
  media: [],
  settings: {},
};

const imagePost = {
  ...textPost,
  media: [{ id: 'photo', path: mediaUrl }],
};

const videoPost = {
  ...textPost,
  media: [{ id: 'video', path: videoUrl }],
};

async function expectSanitizedFailure(
  request: Promise<unknown>,
  secrets: string[] = [accessToken, mediaUrl]
) {
  let thrown: unknown;
  try {
    await request;
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toBeInstanceOf(Error);
  // message and stack are not enumerable: JSON.stringify leaves them out
  const { message, stack } = thrown as Error;
  for (const secret of secrets) {
    expect(`${message} ${stack} ${JSON.stringify(thrown)}`).not.toContain(
      secret
    );
  }
}

describe('VkProvider verified publishing', () => {
  let provider: TestVkProvider;

  beforeEach(() => {
    provider = new TestVkProvider();
    vi.clearAllMocks();
    vi.mocked(axios.get).mockReset().mockResolvedValue({ data: 'media-data' });
    vi.mocked(axios.post).mockReset();
  });

  it('opts into proactive token refresh', () => {
    expect(new VkProvider().refreshCron).toBe(true);
  });

  it('preserves the personal VK OAuth scope contract', () => {
    expect(new VkProvider().scopes).toMatchInlineSnapshot(`
      [
        "vkid.personal_info",
        "email",
        "wall",
        "status",
        "docs",
        "photos",
        "video",
      ]
    `);
  });

  it('throws RefreshToken when a media API returns VK error 5', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ error: { error_code: 5, error_msg: 'expired' } })
    );

    const request = provider.upload('1', accessToken, imagePost);
    await expect(request).rejects.toBeInstanceOf(RefreshToken);
    await expectSanitizedFailure(request);
  });

  it('rejects a media upload response without upload_url', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(response({ response: {} }));

    const request = provider.upload('1', accessToken, imagePost);
    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request);
  });

  it.each([
    [{ upload_url: { malicious: true } }, 'object'],
    [{ upload_url: true }, 'boolean'],
    [{ upload_url: 123 }, 'number'],
    [{ upload_url: '' }, 'empty'],
    [{ upload_url: 'not-a-url' }, 'malformed'],
    [{ upload_url: 'javascript:alert(1)' }, 'unsafe protocol'],
  ])('rejects a %s upload URL (%s)', async (uploadResponse) => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ response: uploadResponse })
    );
    vi.mocked(axios.get).mockResolvedValue({ data: 'image-data' });
    vi.mocked(axios.post).mockResolvedValue({
      data: { photo: 'photo', server: 1, hash: 'hash' },
    });

    const request = provider.upload('1', accessToken, imagePost);
    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request, [accessToken, mediaUrl]);
    expect(axios.get).toHaveBeenCalledOnce();
  });

  it.each([
    [{ malicious: true }, 'object'],
    [true, 'boolean'],
    [0, 'zero'],
    [-1, 'negative'],
    [1.5, 'fractional'],
    ['', 'empty'],
    ['not-an-id', 'nonnumeric'],
  ])('rejects a %s video ID (%s)', async (videoId) => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ response: { upload_url: uploadUrl, video_id: videoId } })
    );
    vi.mocked(axios.get).mockResolvedValue({ data: 'video-data' });
    vi.mocked(axios.post).mockResolvedValue({ data: {} });

    const request = provider.upload('1', accessToken, videoPost);
    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request, [accessToken, videoUrl, uploadUrl]);
    expect(axios.get).toHaveBeenCalledOnce();
  });

  it('preserves a digit-only video ID without numeric conversion', async () => {
    const videoId = '90071992547409931234567890';
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ response: { upload_url: uploadUrl, video_id: videoId } })
    );
    vi.mocked(axios.get).mockResolvedValue({ data: 'video-data' });
    vi.mocked(axios.post).mockResolvedValue({ data: {} });

    await expect(provider.upload('1', accessToken, videoPost)).resolves.toEqual(
      [{ id: videoId, type: 'video' }]
    );
  });

  it.each([
    [{ server: 1, hash: 'hash' }, 'photo'],
    [{ photo: 'photo', hash: 'hash' }, 'server'],
    [{ photo: 'photo', server: 1 }, 'hash'],
    [{ photo: { malicious: true }, server: 1, hash: 'hash' }, 'photo type'],
    [{ photo: 'photo', server: 0, hash: 'hash' }, 'server value'],
    [{ photo: 'photo', server: 1, hash: false }, 'hash type'],
  ])(
    'rejects a photo upload response with invalid %s (%s)',
    async (uploadResponse, field) => {
      const fetchMock = vi
        .spyOn(provider, 'fetch')
        .mockResolvedValue(response({ response: { upload_url: uploadUrl } }));
      vi.mocked(axios.get).mockResolvedValue({ data: 'image-data' });
      vi.mocked(axios.post).mockResolvedValue({ data: uploadResponse });

      const request = provider.upload('1', accessToken, imagePost);
      await expect(request).rejects.toBeInstanceOf(BadBody);
      await expectSanitizedFailure(request, [accessToken, mediaUrl, uploadUrl]);
      // Empty or mistyped photo/hash is retried with a fresh upload server;
      // a bad server ID is not. Nothing is saved either way.
      expect(fetchMock).toHaveBeenCalledTimes(
        field.startsWith('server') ? 1 : 6
      );
    }
  );

  it('retries a transient photo upload failure with a fresh upload server', async () => {
    const fetchMock = vi
      .spyOn(provider, 'fetch')
      .mockResolvedValueOnce(response({ response: { upload_url: uploadUrl } }))
      .mockResolvedValueOnce(response({ response: { upload_url: uploadUrl } }))
      .mockResolvedValueOnce(
        response({ response: [{ id: 456, owner_id: 1 }] })
      );
    vi.mocked(axios.get).mockResolvedValue({ data: 'image-data' });
    vi.mocked(axios.post)
      .mockResolvedValueOnce({ data: { photo: '', server: 1, hash: '' } })
      .mockResolvedValueOnce({
        data: { photo: 'photo', server: 1, hash: 'hash' },
      });

    await expect(provider.upload('1', accessToken, imagePost)).resolves.toEqual(
      [{ id: '456', type: 'photo' }]
    );
    expect(
      fetchMock.mock.calls.map(([url]) => url.split('?')[0].split('/').at(-1))
    ).toEqual([
      'photos.getWallUploadServer',
      'photos.getWallUploadServer',
      'photos.saveWallPhoto',
    ]);
  });

  it('does not retry an upload server error code', async () => {
    const fetchMock = vi
      .spyOn(provider, 'fetch')
      .mockResolvedValue(response({ response: { upload_url: uploadUrl } }));
    vi.mocked(axios.get).mockResolvedValue({ data: 'image-data' });
    vi.mocked(axios.post).mockResolvedValue({
      data: { error: 'ERR_UPLOAD_BAD_IMAGE_SIZE', hash: 'hash' },
    });

    await expect(provider.upload('1', accessToken, imagePost)).rejects.toThrow(
      'VK photos.getWallUploadServer returned invalid upload fields (ERR_UPLOAD_BAD_IMAGE_SIZE)'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a video upload failure', async () => {
    const fetchMock = vi
      .spyOn(provider, 'fetch')
      .mockResolvedValue(
        response({ response: { upload_url: uploadUrl, video_id: 7 } })
      );
    vi.mocked(axios.get).mockResolvedValue({ data: 'video-data' });
    vi.mocked(axios.post).mockRejectedValue(new Error('upload failed'));

    await expect(
      provider.upload('1', accessToken, videoPost)
    ).rejects.toBeInstanceOf(BadBody);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a saved photo response without an ID', async () => {
    vi.spyOn(provider, 'fetch')
      .mockResolvedValueOnce(response({ response: { upload_url: uploadUrl } }))
      .mockResolvedValueOnce(response({ response: [{}] }));
    vi.mocked(axios.get).mockResolvedValue({ data: 'image-data' });
    vi.mocked(axios.post).mockResolvedValue({
      data: { photo: 'photo', server: 1, hash: 'hash' },
    });

    const request = provider.upload('1', accessToken, imagePost);
    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request, [accessToken, mediaUrl, uploadUrl]);
  });

  it.each([
    [{ malicious: true }, 'object'],
    [false, 'boolean'],
    [0, 'zero'],
    [-1, 'negative'],
    [2.5, 'fractional'],
    ['', 'empty'],
    ['not-an-id', 'nonnumeric'],
  ])('rejects a %s saved photo ID (%s)', async (photoId) => {
    vi.spyOn(provider, 'fetch')
      .mockResolvedValueOnce(response({ response: { upload_url: uploadUrl } }))
      .mockResolvedValueOnce(response({ response: [{ id: photoId }] }));
    vi.mocked(axios.get).mockResolvedValue({ data: 'image-data' });
    vi.mocked(axios.post).mockResolvedValue({
      data: { photo: 'photo', server: 1, hash: 'hash' },
    });

    const request = provider.upload('1', accessToken, imagePost);
    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request, [accessToken, mediaUrl, uploadUrl]);
  });

  it('preserves a digit-only saved photo ID without numeric conversion', async () => {
    const photoId = '90071992547409931234567890';
    vi.spyOn(provider, 'fetch')
      .mockResolvedValueOnce(response({ response: { upload_url: uploadUrl } }))
      .mockResolvedValueOnce(response({ response: [{ id: photoId }] }));
    vi.mocked(axios.get).mockResolvedValue({ data: 'image-data' });
    vi.mocked(axios.post).mockResolvedValue({
      data: { photo: 'photo', server: 1, hash: 'hash' },
    });

    await expect(provider.upload('1', accessToken, imagePost)).resolves.toEqual(
      [{ id: photoId, type: 'photo' }]
    );
  });

  it('sanitizes an Axios media download failure', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ response: { upload_url: uploadUrl } })
    );
    vi.mocked(axios.get).mockRejectedValue(
      Object.assign(new Error('download failed'), {
        config: { url: mediaUrl },
      })
    );

    const request = provider.upload('1', accessToken, imagePost);
    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request, [accessToken, mediaUrl, uploadUrl]);
  });

  it('sanitizes an Axios media upload failure', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ response: { upload_url: uploadUrl } })
    );
    vi.mocked(axios.get).mockResolvedValue({ data: 'image-data' });
    vi.mocked(axios.post).mockRejectedValue(
      Object.assign(new Error('upload failed'), {
        config: { url: uploadUrl },
      })
    );

    const request = provider.upload('1', accessToken, imagePost);
    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request, [accessToken, mediaUrl, uploadUrl]);
  });

  it('rejects non-refresh VK media errors without leaking credentials', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ error: { error_code: 15, error_msg: 'access denied' } })
    );

    const request = provider.upload('1', accessToken, imagePost);
    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request);
  });

  it('rejects a wall.post response without post_id', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(response({ response: {} }));

    const request = provider.post('1', accessToken, [textPost]);
    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request);
  });

  it('returns a concrete release URL for a verified post_id', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ response: { post_id: 77 } })
    );

    await expect(
      provider.post('1', accessToken, [textPost])
    ).resolves.toMatchObject([
      {
        postId: '77',
        releaseURL: 'https://vk.com/feed?w=wall1_77',
        status: 'completed',
      },
    ]);
  });

  it('rejects an empty wall.post ID', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ response: { post_id: '' } })
    );

    await expect(
      provider.post('1', accessToken, [textPost])
    ).rejects.toBeInstanceOf(BadBody);
  });

  it.each([
    [{ malicious: true }, 'object'],
    [true, 'boolean'],
    [0, 'zero'],
    [-1, 'negative'],
    [1.5, 'fractional'],
    ['abc', 'nonnumeric'],
  ])('rejects a %s wall.post ID (%s)', async (postId) => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ response: { post_id: postId } })
    );

    await expect(
      provider.post('1', accessToken, [textPost])
    ).rejects.toBeInstanceOf(BadBody);
  });

  it('preserves a valid digit-only wall.post ID without numeric conversion', async () => {
    const postId = '90071992547409931234567890';
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ response: { post_id: postId } })
    );

    await expect(provider.post('1', accessToken, [textPost])).resolves.toEqual([
      expect.objectContaining({ postId }),
    ]);
  });

  it('rejects a wall.createComment response without comment_id', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(response({ response: {} }));

    const request = provider.comment(
      '1',
      '77',
      undefined,
      accessToken,
      [textPost],
      {} as any
    );
    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request);
  });

  it('rejects an empty wall.createComment ID', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ response: { comment_id: '' } })
    );

    await expect(
      provider.comment('1', '77', undefined, accessToken, [textPost], {} as any)
    ).rejects.toBeInstanceOf(BadBody);
  });

  it.each([
    [{ malicious: true }, 'object'],
    [false, 'boolean'],
    [0, 'zero'],
    [-1, 'negative'],
    [2.5, 'fractional'],
    ['not-an-id', 'nonnumeric'],
  ])('rejects a %s wall.createComment ID (%s)', async (commentId) => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ response: { comment_id: commentId } })
    );

    await expect(
      provider.comment('1', '77', undefined, accessToken, [textPost], {} as any)
    ).rejects.toBeInstanceOf(BadBody);
  });
});

// A stand-in for VK: the upload server refuses files the way pu.vk.com does and
// the API answers error 6, either on demand or to calls sent at the same time.
describe('VkProvider personal page with several photos', () => {
  let provider: TestVkProvider;
  let calls: string[];
  let uploadsInFlight: number;
  let maxUploadsInFlight: number;

  const photoPost = (count: number) => ({
    ...textPost,
    media: Array.from({ length: count }, (_, index) => ({
      id: `photo-${index + 1}`,
      path: `https://media.example/photo-${index + 1}.jpg`,
    })),
  });
  // axios keeps the upload URL in the config and the host or IP in the message
  const uploadHost = '93.186.225.1:443';
  const uploadRefused = (reason: { status?: number; code?: string } = {}) =>
    Object.assign(new Error(`connect failed ${uploadHost}`), {
      config: { url: uploadUrl },
      ...(reason.status ? { response: { status: reason.status } } : {}),
      ...(reason.code ? { code: reason.code } : {}),
    });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 1));
  const countCalls = (method: string) =>
    calls.filter((call) => call === method).length;

  // `refusals` lists, per photo number, how the first uploads of it fail
  const mockUploadServer = (refusals: Record<string, Error[]> = {}) => {
    const left = Object.fromEntries(
      Object.entries(refusals).map(([photo, errors]) => [photo, [...errors]])
    );
    vi.mocked(axios.get).mockImplementation(async (path) => ({
      data: String(path),
    }));
    vi.mocked(axios.post).mockImplementation(async (_url, form: any) => {
      const photo =
        /photo-(\d+)\.jpg/.exec(form.getBuffer().toString())?.[1] || 'video';
      uploadsInFlight++;
      maxUploadsInFlight = Math.max(maxUploadsInFlight, uploadsInFlight);
      await tick();
      uploadsInFlight--;
      const refusal = left[photo]?.shift();
      if (refusal) throw refusal;
      return { data: { photo: `uploaded-${photo}`, server: 1, hash: 'hash' } };
    });
  };

  // `rateLimited` lists how many first calls of a method answer error 6;
  // calls above `maxParallel` in flight answer it as well
  const mockVkApi = (
    rateLimited: Record<string, number> = {},
    maxParallel = Infinity
  ) => {
    const left = { ...rateLimited };
    let callsInFlight = 0;
    vi.spyOn(provider, 'fetch').mockImplementation(
      async (url: string, options?: RequestInit) => {
        const method = new URL(url).pathname.split('/').at(-1)!;
        calls.push(method);
        const tooMany = ++callsInFlight > maxParallel;
        await tick();
        callsInFlight--;
        if (tooMany || left[method] > 0) {
          left[method]--;
          return response({
            error: { error_code: 6, error_msg: 'Too many requests per second' },
          });
        }
        if (method === 'photos.getWallUploadServer') {
          return response({ response: { upload_url: uploadUrl } });
        }
        if (method === 'photos.saveWallPhoto') {
          const photo = String((options!.body as FormData).get('photo'));
          return response({
            response: [{ id: 100 + Number(photo.split('-')[1]), owner_id: 1 }],
          });
        }
        if (method === 'video.save') {
          return response({ response: { upload_url: uploadUrl, video_id: 7 } });
        }
        return response({ response: { post_id: 77, comment_id: 88 } });
      }
    );
  };

  const comment = (post: any) =>
    provider.comment('1', '77', undefined, accessToken, [post], {} as any);
  // runs the publication that ends up calling `method`
  const publish = (method: string, post: any) =>
    method === 'wall.createComment'
      ? comment(post)
      : provider.post('1', accessToken, [post]);
  const pauses = () => vi.mocked(timer).mock.calls.map(([ms]) => ms);

  beforeEach(() => {
    provider = new TestVkProvider();
    calls = [];
    uploadsInFlight = 0;
    maxUploadsInFlight = 0;
    vi.clearAllMocks();
    vi.mocked(axios.get).mockReset();
    vi.mocked(axios.post).mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('uploads the photos of a post one at a time and keeps their order', async () => {
    mockUploadServer();
    mockVkApi();

    await expect(
      provider.upload('1', accessToken, photoPost(5))
    ).resolves.toEqual(
      [101, 102, 103, 104, 105].map((id) => ({ id: String(id), type: 'photo' }))
    );
    expect(maxUploadsInFlight).toBe(1);
  });

  it('uploads the photos of a comment one at a time', async () => {
    mockUploadServer();
    mockVkApi();

    await expect(comment(photoPost(3))).resolves.toMatchObject([
      { postId: '88', status: 'completed' },
    ]);
    expect(maxUploadsInFlight).toBe(1);
  });

  // VK allows a user 3 API calls per second. This is the post of 2026-12-16
  // that failed with error 6, not the 5-photo one of 2026-12-17.
  it('does not run into the VK rate limit with 6 photos', async () => {
    mockUploadServer();
    mockVkApi({}, 3);

    await expect(
      provider.post('1', accessToken, [photoPost(6)])
    ).resolves.toMatchObject([{ postId: '77', status: 'completed' }]);
    expect(calls).toHaveLength(13);
  });

  it.each([
    ['answers HTTP 503', uploadRefused({ status: 503 })],
    ['drops the connection', uploadRefused({ code: 'ECONNRESET' })],
  ])(
    'publishes 5 photos when the upload server %s five times for one of them',
    async (_case, refusal) => {
      mockUploadServer({ 3: Array(5).fill(refusal) });
      mockVkApi();

      await expect(
        provider.post('1', accessToken, [photoPost(5)])
      ).resolves.toMatchObject([{ postId: '77', status: 'completed' }]);
      expect(countCalls('photos.getWallUploadServer')).toBe(10);
      expect(countCalls('photos.saveWallPhoto')).toBe(5);
      expect(countCalls('wall.post')).toBe(1);
      expect(pauses()).toEqual([1000, 3000, 5000, 10000, 15000]);
    }
  );

  it.each([
    ['photos.getWallUploadServer', 5],
    ['photos.saveWallPhoto', 5],
    ['wall.post', 1],
    ['wall.createComment', 1],
  ])(
    'waits and repeats only %s when VK answers error 6 to it',
    async (method, normalCalls) => {
      mockUploadServer();
      mockVkApi({ [method]: 1 });

      await expect(publish(method, photoPost(5))).resolves.toMatchObject([
        { status: 'completed' },
      ]);
      expect(countCalls(method)).toBe(normalCalls + 1);
      expect(axios.post).toHaveBeenCalledTimes(5);
      expect(pauses()).toEqual([1000]);
    }
  );

  it('repeats wall.post with the same message and attachments', async () => {
    mockUploadServer();
    mockVkApi({ 'wall.post': 1 });

    await provider.post('1', accessToken, [photoPost(2)]);

    const bodies = vi
      .mocked(provider.fetch)
      .mock.calls.filter(([url]) => url.includes('/method/wall.post?'))
      .map(([, options]) => [...(options!.body as FormData).entries()]);
    expect(bodies).toEqual(
      Array(2).fill([
        ['message', 'Hello VK'],
        ['attachments', 'photo1_101,photo1_102'],
      ])
    );
  });

  it('keeps the order of photos and a video, one upload at a time', async () => {
    mockUploadServer();
    mockVkApi();
    const [first, second] = photoPost(2).media;

    await expect(
      provider.upload('1', accessToken, {
        ...textPost,
        media: [first, videoPost.media[0], second],
      })
    ).resolves.toEqual([
      { id: '101', type: 'photo' },
      { id: '7', type: 'video' },
      { id: '102', type: 'photo' },
    ]);
    expect(maxUploadsInFlight).toBe(1);
  });

  // A plain error would make the workflow run the whole publication again, up
  // to 5 times without a pause, saving the photos again each time.
  it.each([
    ['photos.getWallUploadServer', photoPost(1)],
    ['photos.saveWallPhoto', photoPost(1)],
    ['video.save', videoPost],
    ['wall.post', photoPost(1)],
    ['wall.createComment', photoPost(1)],
  ])(
    'gives up with BadBody when VK keeps answering error 6 to %s',
    async (method, post) => {
      mockUploadServer();
      mockVkApi({ [method]: Infinity });

      const request = publish(method, post);
      await expect(request).rejects.toBeInstanceOf(BadBody);
      await expect(request).rejects.toThrow(
        `VK ${method} failed with error 6 (too many requests per second)`
      );
      expect(countCalls(method)).toBe(4);
      expect(pauses()).toEqual([1000, 3000, 5000]);
    }
  );

  // VK may have published it before the connection broke
  it.each(['wall.post', 'wall.createComment'])(
    'never repeats %s after a network failure',
    async (method) => {
      mockUploadServer();
      mockVkApi();
      const answer = vi.mocked(provider.fetch).getMockImplementation()!;
      vi.mocked(provider.fetch).mockImplementation(async (url, options) => {
        const result = await answer(url, options);
        if (url.includes(`/method/${method}?`)) {
          throw new TypeError('fetch failed');
        }
        return result;
      });

      await expect(publish(method, photoPost(2))).rejects.toThrow();
      expect(countCalls(method)).toBe(1);
      expect(axios.post).toHaveBeenCalledTimes(2);
    }
  );

  it.each([9, 29])('does not repeat a call after VK error %s', async (code) => {
    const fetchMock = vi
      .spyOn(provider, 'fetch')
      .mockResolvedValue(response({ error: { error_code: code } }));

    await expect(provider.post('1', accessToken, [textPost])).rejects.toThrow(
      `VK wall.post failed with error ${code}`
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the HTTP status', { status: 502 }, ' (HTTP 502)'],
    ['the network code', { code: 'ECONNREFUSED' }, ' (ECONNREFUSED)'],
    ['nothing for an unsafe code', { code: `refused by ${uploadUrl}` }, ''],
  ])(
    'tries a photo 6 times, then reports %s of the last attempt only',
    async (_case, lastReason, suffix) => {
      mockUploadServer({
        1: [
          ...Array(5).fill(uploadRefused({ status: 503 })),
          uploadRefused(lastReason),
        ],
      });
      mockVkApi();

      const request = provider.upload('1', accessToken, photoPost(1));
      const secrets = [accessToken, uploadUrl, uploadHost, 'media.example'];
      await expectSanitizedFailure(request, secrets);
      await expect(request).rejects.toMatchObject({
        message: `VK photos.getWallUploadServer media upload failed${suffix}`,
      });
      expect(countCalls('photos.getWallUploadServer')).toBe(6);
      for (const secret of secrets) {
        expect(
          JSON.stringify(vi.mocked(console.warn).mock.calls)
        ).not.toContain(secret);
      }
    }
  );
});

describe('VkProvider OAuth response validation', () => {
  let provider: TestVkProvider;

  beforeEach(() => {
    provider = new TestVkProvider();
    vi.clearAllMocks();
  });

  it('preserves the personal VK AuthTokenDetails shape', async () => {
    vi.spyOn(provider, 'fetch')
      .mockResolvedValueOnce(
        response({
          response: {
            access_token: 'new-access-secret',
            refresh_token: 'new-refresh-secret',
            expires_in: 3600,
          },
        })
      )
      .mockResolvedValueOnce(
        response({
          response: {
            user: {
              user_id: '123',
              first_name: 'Ada',
              last_name: 'Lovelace',
              avatar: 'https://cdn.example.test/avatar.png',
            },
          },
        })
      );

    await expect(
      provider.authenticate({
        code: 'authorization-code&&&&device-1',
        codeVerifier: 'verifier',
      })
    ).resolves.toMatchInlineSnapshot(`
      {
        "accessToken": "new-access-secret",
        "expiresIn": 3000,
        "id": "123",
        "name": "Ada Lovelace",
        "picture": "https://cdn.example.test/avatar.png",
        "refreshToken": "new-refresh-secret&&&&device-1",
        "username": "ada",
      }
    `);
  });

  it('rejects a successful auth response without an access token before user_info', async () => {
    const fetchMock = vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({
        response: {
          refresh_token: 'refresh-secret',
          expires_in: 3600,
        },
      })
    );

    const request = provider.authenticate({
      code: 'authorization-code&&&&device-1',
      codeVerifier: 'verifier',
    });

    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request, ['refresh-secret']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a successful refresh response without a refresh token', async () => {
    const fetchMock = vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({
        response: {
          access_token: 'new-access-secret',
          expires_in: 3600,
        },
      })
    );

    const request = provider.refreshToken('old-refresh-secret&&&&device-1');

    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request, [
      'old-refresh-secret',
      'new-access-secret',
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a successful auth response without expires_in', async () => {
    const fetchMock = vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({
        response: {
          access_token: 'new-access-secret',
          refresh_token: 'new-refresh-secret',
        },
      })
    );

    const request = provider.authenticate({
      code: 'authorization-code&&&&device-1',
      codeVerifier: 'verifier',
    });

    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request, [
      'new-access-secret',
      'new-refresh-secret',
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a successful user_info response without a nested user', async () => {
    vi.spyOn(provider, 'fetch')
      .mockResolvedValueOnce(
        response({
          response: {
            access_token: 'new-access-secret',
            refresh_token: 'new-refresh-secret',
            expires_in: 3600,
          },
        })
      )
      .mockResolvedValueOnce(response({ response: {} }));

    const request = provider.authenticate({
      code: 'authorization-code&&&&device-1',
      codeVerifier: 'verifier',
    });

    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request, [
      'new-access-secret',
      'new-refresh-secret',
    ]);
  });

  it('rejects a nested user without required profile fields', async () => {
    vi.spyOn(provider, 'fetch')
      .mockResolvedValueOnce(
        response({
          response: {
            access_token: 'new-access-secret',
            refresh_token: 'new-refresh-secret',
            expires_in: 3600,
          },
        })
      )
      .mockResolvedValueOnce(
        response({ response: { user: { user_id: '123' } } })
      );

    const request = provider.authenticate({
      code: 'authorization-code&&&&device-1',
      codeVerifier: 'verifier',
    });

    await expect(request).rejects.toBeInstanceOf(BadBody);
    await expectSanitizedFailure(request, [
      'new-access-secret',
      'new-refresh-secret',
    ]);
  });

  it('rejects an auth code without a device ID before contacting VK', async () => {
    const fetchMock = vi.spyOn(provider, 'fetch');

    await expect(
      provider.authenticate({
        code: 'authorization-code',
        codeVerifier: 'verifier',
      })
    ).rejects.toBeInstanceOf(BadBody);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('VkProvider analytics', () => {
  let provider: VkProvider;
  const now = Math.floor(Date.now() / 1000);
  const wallPost = (date: number, views: number, likes: number) => ({
    id: 1,
    date,
    views: { count: views },
    likes: { count: likes },
    reposts: { count: 1 },
    comments: { count: 2 },
  });

  beforeEach(() => {
    provider = new VkProvider();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('reads post counters from wall.getById on the user wall', async () => {
    const fetchMock = vi
      .spyOn(provider, 'fetch')
      .mockResolvedValue(
        response({ response: { items: [wallPost(now, 120, 7)] } })
      );

    const result = await provider.postAnalytics('42', accessToken, '15', 7);

    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe('/method/wall.getById');
    expect(url.searchParams.get('posts')).toBe('42_15');
    expect(result.map(({ label, data }) => [label, data[0].total])).toEqual([
      ['Views', '120'],
      ['Likes', '7'],
      ['Reposts', '1'],
      ['Comments', '2'],
    ]);
  });

  it('returns no post analytics when VK answers with an error', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ error: { error_code: 15, error_msg: 'Access denied' } })
    );

    await expect(
      provider.postAnalytics('42', accessToken, '15', 7)
    ).resolves.toEqual([]);
  });

  it('asks for a token refresh when the token expired (error 5)', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ error: { error_code: 5, error_msg: 'expired' } })
    );

    await expect(
      provider.postAnalytics('42', accessToken, '15', 7)
    ).rejects.toBeInstanceOf(RefreshToken);
    await expect(
      provider.analytics('42', accessToken, 7)
    ).rejects.toBeInstanceOf(RefreshToken);
  });

  it('builds channel analytics from followers and recent wall posts', async () => {
    const fetchMock = vi
      .spyOn(provider, 'fetch')
      .mockImplementation(async (url: string) =>
        url.includes('/method/users.get')
          ? response({ response: [{ id: 42, followers_count: 300 }] })
          : response({
              response: {
                items: [
                  wallPost(now, 100, 5),
                  wallPost(now - 60, 50, 1),
                  wallPost(now - 40 * 86400, 999, 999),
                ],
              },
            })
      );

    const result = await provider.analytics('42', accessToken, 7);

    const wallUrl = new URL(
      fetchMock.mock.calls.find(([url]) => url.includes('wall.get'))![0]
    );
    expect(wallUrl.searchParams.get('owner_id')).toBe('42');
    const byLabel = Object.fromEntries(
      result.map((item) => [item.label, item])
    );
    expect(Object.keys(byLabel)).toEqual([
      'Subscribers',
      'Posts',
      'Views',
      'Likes',
      'Reposts',
      'Comments',
    ]);
    expect(byLabel.Subscribers.data[0].total).toBe('300');
    expect(byLabel.Views.data).toHaveLength(7);
    const sum = (label: string) =>
      byLabel[label].data.reduce((acc, { total }) => acc + Number(total), 0);
    expect(sum('Posts')).toBe(2);
    expect(sum('Views')).toBe(150);
    expect(sum('Likes')).toBe(6);
  });

  it('throws when VK answers with an error so the empty result is not cached', async () => {
    vi.spyOn(provider, 'fetch').mockResolvedValue(
      response({ error: { error_code: 15, error_msg: 'Access denied' } })
    );

    await expect(provider.analytics('42', accessToken, 7)).rejects.toThrow();
  });
});
