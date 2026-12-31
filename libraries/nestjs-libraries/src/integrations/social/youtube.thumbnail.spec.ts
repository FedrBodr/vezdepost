import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { google } from 'googleapis';
import { BadBody, RefreshToken } from '../social.abstract';
import { YoutubeProvider } from './youtube.provider';

vi.mock('@gitroom/helpers/utils/timer', () => ({
  timer: vi.fn().mockResolvedValue(undefined),
}));

const LINK = 'https://www.youtube.com/watch?v=video-1';
const pendingData = {
  uploadUri: 'https://upload.example/session',
  videoSize: 4,
  path: '/uploads/video.mp4',
  uploadedBytes: 0,
  thumbnail: '/uploads/cover.jpg',
};

const googleError = (status: number, body: unknown) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    status,
    response: { status, data: body },
  });

describe('YouTube cover', () => {
  let provider: YoutubeProvider;
  let setThumbnail: ReturnType<typeof vi.fn>;
  let network: ReturnType<typeof vi.fn>;
  let uploaded: number;

  const finalize = () =>
    provider.finalizePost('token-fixture', pendingData, {} as never);

  beforeEach(() => {
    provider = new YoutubeProvider();
    setThumbnail = vi.fn().mockResolvedValue({});
    vi.spyOn(google, 'youtube').mockReturnValue({
      thumbnails: { set: setThumbnail },
    } as never);
    vi.spyOn(provider as any, 'mediaChunk').mockResolvedValue(
      Buffer.from('data')
    );
    vi.spyOn(provider as any, 'readOrFetch').mockResolvedValue(
      Buffer.from('cover')
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    // the upload session: empty until the bytes arrive, then the video exists
    uploaded = 0;
    network = vi.fn(async (_url: string, options: any) => {
      const probe = options.headers['Content-Range'].startsWith('bytes */');
      if (!probe) {
        uploaded++;
      }
      return uploaded
        ? new Response(JSON.stringify({ id: 'video-1' }), { status: 200 })
        : new Response(null, { status: 308 });
    });
    vi.stubGlobal('fetch', network);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('finishes without a notice when the cover is set', async () => {
    await expect(finalize()).resolves.toEqual({
      status: 'completed',
      postId: 'video-1',
      releaseURL: LINK,
    });
    expect(setThumbnail).toHaveBeenCalledOnce();
    expect(setThumbnail.mock.calls[0][0].videoId).toBe('video-1');
  });

  it.each([
    [
      'a wrong format',
      googleError(400, { error: { errors: [{ reason: 'imageFormatUnsupported' }] } }),
      'We have uploaded your video but the thumbnail format is not supported, please use JPEG or PNG',
    ],
    [
      'a missing right',
      googleError(403, {
        error: { errors: [{ domain: 'youtube.thumbnail', reason: 'forbidden' }] },
      }),
      'Your account is not verified, we have uploaded your video but we could not set the thumbnail. Please verify your account and try again',
    ],
    [
      'a used up quota',
      googleError(403, { error: { errors: [{ reason: 'quotaExceeded' }] } }),
      'исчерпан дневной лимит запросов к YouTube',
    ],
    [
      'an answer we do not know',
      googleError(400, '<img src=x onerror=alert(1)>'),
      'YouTube не принял файл',
    ],
  ])(
    'keeps the video published after %s, without a second attempt',
    async (_name, error, reason) => {
      setThumbnail.mockRejectedValue(error);

      await expect(finalize()).resolves.toEqual({
        status: 'completed',
        postId: 'video-1',
        releaseURL: LINK,
        notice: `Видео опубликовано, обложка не установлена: ${reason}. Добавьте её в YouTube Studio`,
      });
      expect(setThumbnail).toHaveBeenCalledOnce();
      expect(uploaded).toBe(1);
    }
  );

  it.each([
    ['a failure of the server', googleError(503, {})],
    ['too many requests', googleError(429, {})],
    [
      'a rate limit with another status',
      googleError(403, { error: { errors: [{ reason: 'rateLimitExceeded' }] } }),
    ],
    ['no answer', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })],
  ])('tries again after %s', async (_name, error) => {
    setThumbnail.mockRejectedValueOnce(error);

    const result = await finalize();

    expect(result).not.toHaveProperty('notice');
    expect(result.status).toBe('completed');
    expect(setThumbnail).toHaveBeenCalledTimes(2);
    expect(uploaded).toBe(1);
  });

  it('gives up after three attempts, the video stays published', async () => {
    setThumbnail.mockRejectedValue(googleError(503, {}));

    await expect(finalize()).resolves.toMatchObject({
      status: 'completed',
      releaseURL: LINK,
      notice:
        'Видео опубликовано, обложка не установлена: YouTube не ответил. Добавьте её в YouTube Studio',
    });
    expect(setThumbnail).toHaveBeenCalledTimes(3);
  });

  it('names too many requests as the reason when they do not stop', async () => {
    setThumbnail.mockRejectedValue(
      googleError(429, { error: { errors: [{ reason: 'uploadRateLimitExceeded' }] } })
    );

    await expect(finalize()).resolves.toMatchObject({
      notice:
        'Видео опубликовано, обложка не установлена: слишком много запросов к YouTube. Добавьте её в YouTube Studio',
    });
    expect(setThumbnail).toHaveBeenCalledTimes(3);
  });

  it('reads a missing cover again, then names the file as the reason', async () => {
    const read = vi
      .spyOn(provider as any, 'readOrFetch')
      .mockRejectedValue(
        Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
      );

    await expect(finalize()).resolves.toMatchObject({
      status: 'completed',
      releaseURL: LINK,
      notice:
        'Видео опубликовано, обложка не установлена: не удалось прочитать файл. Добавьте её в YouTube Studio',
    });
    expect(read).toHaveBeenCalledTimes(3);
    expect(setThumbnail).not.toHaveBeenCalled();
  });

  it('gives an unreadable cover its own reason', async () => {
    vi.spyOn(provider as any, 'readOrFetch').mockRejectedValue(
      new BadBody(
        '',
        '{}',
        '{}',
        'We could not read the media for this post, so it was not published'
      )
    );

    await expect(finalize()).resolves.toMatchObject({
      status: 'completed',
      notice:
        'Видео опубликовано, обложка не установлена: не удалось прочитать файл. Добавьте её в YouTube Studio',
    });
    expect(setThumbnail).not.toHaveBeenCalled();
  });

  it.each([
    ['known', { error: { status: 'UNAUTHENTICATED' } }],
    ['unknown', { error: { code: 401, message: 'Something new' } }],
  ])(
    'asks for a new token on 401 with an %s body, then sets the cover of the same video',
    async (_name, body) => {
      setThumbnail.mockRejectedValueOnce(googleError(401, body));

      await expect(finalize()).rejects.toBeInstanceOf(RefreshToken);

      // what the workflow does next: check, then finalize with the new token
      const check = await provider.checkPostStatus(
        'new-token',
        pendingData,
        {} as never
      );
      expect(check.status).toBe('ready');
      await expect(
        provider.finalizePost(
          'new-token',
          (check as { pendingData: typeof pendingData }).pendingData,
          {} as never
        )
      ).resolves.toEqual({
        status: 'completed',
        postId: 'video-1',
        releaseURL: LINK,
      });
      expect(uploaded).toBe(1);
    }
  );

  it('still fails the post when the video itself was refused', async () => {
    network.mockImplementation(async (_url: string, options: any) =>
      options.headers['Content-Range'].startsWith('bytes */')
        ? new Response(null, { status: 308 })
        : new Response('{"reason":"uploadLimitExceeded"}', { status: 400 })
    );

    const failure = await finalize().catch((error) => error);

    expect(failure).toBeInstanceOf(BadBody);
    expect(failure.message).toBe(
      'You have reached your daily upload limit, please try again tomorrow.'
    );
    expect(setThumbnail).not.toHaveBeenCalled();
  });

  it('completes a post of the old workflows too', async () => {
    vi.spyOn(provider, 'postPending').mockResolvedValue([
      { id: 'post-1', postId: '', releaseURL: '', status: 'pending', pendingData },
    ]);
    setThumbnail.mockRejectedValue(googleError(400, {}));

    await expect(
      provider.post('channel', 'token', [], {} as never)
    ).resolves.toEqual([
      { id: 'post-1', postId: 'video-1', releaseURL: LINK, status: 'success' },
    ]);
  });
});

describe('YoutubeProvider.checkValidity', () => {
  const check = (thumbnail?: { path: string } | null) =>
    new YoutubeProvider().checkValidity(
      [[{ path: 'https://cdn.test/video.mp4' }]],
      { thumbnail }
    );

  it.each([
    'https://cdn.test/cover.jpg',
    'https://cdn.test/cover.JPEG?size=1',
    'https://cdn.test/cover.png',
  ])('accepts the cover %s', async (path) => {
    await expect(check({ path })).resolves.toBe(true);
  });

  it.each(['https://cdn.test/cover.webp', 'https://cdn.test/cover.gif'])(
    'refuses the cover %s',
    async (path) => {
      await expect(check({ path })).resolves.toBe(
        'The thumbnail must be a JPEG or PNG image'
      );
    }
  );

  it.each([undefined, null])('needs no cover (%s)', async (thumbnail) => {
    await expect(check(thumbnail)).resolves.toBe(true);
  });
});
