import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node-telegram-bot-api', () => ({ default: vi.fn(() => ({})) }));
vi.mock('@gitroom/nestjs-libraries/integrations/social.abstract', () => ({
  SocialAbstract: class {},
  BadBody: class BadBody extends Error {
    constructor(_id: string, _json: string, _body: unknown, message = '') {
      super(message);
      this.name = 'BadBody';
    }
  },
  RefreshToken: class RefreshToken extends Error {
    constructor(_id: string, _json: string, _body: unknown, message = '') {
      super(message);
      this.name = 'RefreshToken';
    }
  },
}));
vi.mock('@gitroom/nestjs-libraries/services/make.is', () => ({
  makeId: vi.fn(() => 'nonce'),
}));

import { TelegramStoriesProvider } from './telegram.stories.provider';
import { buildStoryLinkArea } from './telegram.stories.media';
import { MemoryKeyValueStore } from './telegram.kv.store';
import { TelegramApiError } from './telegram.rich.api';

const connection = (patch: any = {}) => ({
  id: 'bc-1',
  user: { id: 7, first_name: 'Dmitry', username: 'fedr', is_premium: true },
  is_enabled: true,
  rights: { can_manage_stories: true },
  ...patch,
});

const make = (patch: any = {}) => {
  const store = new MemoryKeyValueStore();
  let nextId = 500;
  const deps = {
    store,
    api: {
      getBusinessConnection: vi.fn().mockResolvedValue(connection()),
      postStory: vi.fn(async () => ({ id: nextId++ })),
    },
    hub: {
      poll: vi.fn(),
      findConnectionCommand: vi.fn(),
      findBusinessConnection: vi.fn(),
    },
    readMedia: vi.fn(async (path: string) => Buffer.from(path)),
    preparePhoto: vi.fn(async () => Buffer.from('jpeg')),
    prepareVideo: vi.fn(async () => ({
      file: Buffer.from('mp4'),
      durationSeconds: 9,
    })),
    probeDuration: vi.fn(async () => 10),
    wait: vi.fn(async () => undefined),
    ...patch,
  };
  return { provider: new TelegramStoriesProvider(deps), deps, store };
};

const post = (
  settings: any = {},
  media: any[] = [
    { id: 'a', type: 'image', path: 'https://cdn/a.jpg' },
    { id: 'b', type: 'video', path: 'https://cdn/b.mp4' },
  ]
) =>
  [
    {
      id: 'post-1',
      message:
        '<p><strong>Hello</strong> <a href="https://x.test">link</a></p><h2>Title</h2>',
      settings,
      media,
    },
  ] as any;

describe('TelegramStoriesProvider', () => {
  beforeEach(() => vi.clearAllMocks());

  it('authenticates only from a server-verified record', async () => {
    const { provider, store } = make();

    await expect(
      provider.authenticate({ code: 'nonce', codeVerifier: 'nonce' })
    ).resolves.toBe('Telegram Stories connection expired. Start again.');

    await store.set(
      'telegram-stories:verified:nonce',
      JSON.stringify({ telegramUserId: 7, businessConnectionId: 'bc-1' })
    );
    await expect(
      provider.authenticate({ code: 'nonce', codeVerifier: 'nonce' })
    ).resolves.toMatchObject({
      id: '7',
      accessToken: 'bc-1',
      name: 'Dmitry',
      username: 'fedr',
    });
  });

  it('refuses a verified record whose connection lost the right', async () => {
    const { provider, store, deps } = make();
    deps.api.getBusinessConnection.mockResolvedValue(
      connection({ rights: {} })
    );
    await store.set(
      'telegram-stories:verified:nonce',
      JSON.stringify({ telegramUserId: 7, businessConnectionId: 'bc-1' })
    );

    await expect(
      provider.authenticate({ code: 'nonce', codeVerifier: 'nonce' })
    ).resolves.toBe(
      'Enable "Manage stories" for the bot in Telegram Business.'
    );
  });

  it('publishes each media as a story with default captions and lifetime', async () => {
    const { provider, deps } = make();

    const [result] = await provider.post('7', 'bc-1', post(), {
      profile: 'fedr',
    } as any);

    const calls = deps.api.postStory.mock.calls.map(([p]: any) => p);
    expect(calls.map((c: any) => [c.kind, c.activePeriod, c.caption])).toEqual([
      [
        'photo',
        86400,
        '<b>Hello</b> <a href="https://x.test">link</a>\n\n<b>Title</b>',
      ],
      ['video', 86400, undefined],
    ]);
    expect(calls[1]).toMatchObject({
      durationSeconds: 9,
      businessConnectionId: 'bc-1',
    });
    expect(result).toEqual({
      id: 'post-1',
      postId: '500,501',
      releaseURL: 'https://t.me/fedr/s/500',
      status: 'completed',
    });
  });

  it('applies per-frame text and lifetime settings', async () => {
    const { provider, deps } = make();

    await provider.post(
      '7',
      'bc-1',
      post({
        active_period: '172800',
        frames: [
          { mediaId: 'b', text: 'custom', caption: 'Second' },
          { mediaId: 'a', text: 'none' },
        ],
      }),
      {} as any
    );

    const calls = deps.api.postStory.mock.calls.map(([p]: any) => [
      p.activePeriod,
      p.caption,
    ]);
    expect(calls).toEqual([
      [172800, undefined],
      [172800, 'Second'],
    ]);
  });

  it('draws the link on its frame and sends the matching area', async () => {
    const { provider, deps } = make();

    await provider.post(
      '7',
      'bc-1',
      post({
        frames: [
          { text: 'none' },
          { text: 'none', link: 'https://vezdego.ru/2d', linkPosition: 'top' },
        ],
      }),
      {} as any
    );

    const link = { url: 'https://vezdego.ru/2d', position: 'top' };
    expect(deps.preparePhoto).toHaveBeenCalledWith(
      expect.any(Buffer),
      undefined
    );
    expect(deps.prepareVideo).toHaveBeenCalledWith(expect.any(Buffer), link);
    const [photo, video] = deps.api.postStory.mock.calls.map(([p]: any) => p);
    expect(photo.areas).toBeUndefined();
    expect(video.areas).toEqual([buildStoryLinkArea(link as any)]);
  });

  it.each([
    'vezdego.ru',
    'http://vezdego.ru',
    'https://',
    'https://vezdego',
    'https://vezdego .ru',
    `https://vezdego.ru/${'a'.repeat(2048)}`,
    5,
  ])('refuses the link %s before publishing', async (link) => {
    const { provider, deps } = make();

    await expect(
      provider.post(
        '7',
        'bc-1',
        post({ frames: [{ text: 'none', link }] }),
        {} as any
      )
    ).rejects.toMatchObject({
      name: 'BadBody',
      message: 'Story 1 link must be a full https:// address.',
    });
    expect(deps.preparePhoto).not.toHaveBeenCalled();
    expect(deps.api.postStory).not.toHaveBeenCalled();
  });

  it('shows why Telegram rejected a story and does not retry it', async () => {
    const { provider, deps } = make();
    deps.api.postStory.mockRejectedValue(
      new TelegramApiError('Bad Request: wrong file', 'postStory', 400)
    );

    await expect(
      provider.post('7', 'bc-1', post(), {} as any)
    ).rejects.toMatchObject({
      name: 'BadBody',
      message: expect.stringContaining(
        'Story 1: Telegram rejected the story: wrong file'
      ),
    });
    expect(deps.api.postStory).toHaveBeenCalledTimes(1);
  });

  it('prepares a broken video once and keeps the details in the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('ffmpeg exited with 1: /tmp/postiz-encode/x');
    const { provider, deps } = make({
      prepareVideo: vi.fn(async () => {
        throw failure;
      }),
    });

    const error = await provider
      .post(
        '7',
        'bc-1',
        post({}, [{ id: 'v', path: 'https://cdn/clip.mp4' }]),
        {} as any
      )
      .catch((e) => e);

    expect(error.name).toBe('BadBody');
    expect(error.message).toBe(
      'Published 0/1 stories.\nStory 1: Could not process the video file'
    );
    expect(deps.prepareVideo).toHaveBeenCalledTimes(1);
    expect(deps.wait).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.any(String), failure);
    log.mockRestore();
  });

  it('retries a lost connection and then explains it', async () => {
    const { provider, deps } = make();
    deps.api.getBusinessConnection.mockRejectedValue(
      Object.assign(new Error(''), { code: 'ETIMEDOUT' })
    );

    await expect(
      provider.post('7', 'bc-1', post(), {} as any)
    ).rejects.toMatchObject({
      name: 'BadBody',
      message: 'Connection failed (ETIMEDOUT), try again later',
    });
    expect(deps.api.getBusinessConnection).toHaveBeenCalledTimes(3);
    expect(deps.wait).toHaveBeenCalledTimes(2);
  });

  it('keeps the channel connected when the refused story has a link', async () => {
    const { provider, deps } = make();
    deps.api.postStory.mockRejectedValue(
      new TelegramApiError(
        'Bad Request: PREMIUM_ACCOUNT_REQUIRED',
        'postStory',
        400
      )
    );

    await expect(
      provider.post(
        '7',
        'bc-1',
        post({ frames: [{ text: 'none', link: 'https://vezdego.ru' }] }),
        {} as any
      )
    ).rejects.toMatchObject({
      name: 'BadBody',
      message: expect.stringContaining('Telegram Premium is required'),
    });
  });

  it('asks for reconnection when the stories right was revoked', async () => {
    const { provider, deps } = make();
    deps.api.getBusinessConnection.mockResolvedValue(
      connection({ is_enabled: false })
    );

    await expect(
      provider.post('7', 'bc-1', post(), {} as any)
    ).rejects.toMatchObject({ name: 'RefreshToken' });
    expect(deps.api.postStory).not.toHaveBeenCalled();
  });

  it('validates media before scheduling', async () => {
    const { provider, deps } = make();

    await expect(provider.checkValidity([[]])).resolves.toBe(
      'Telegram Stories needs at least one photo or video.'
    );
    await expect(
      provider.checkValidity([
        Array.from({ length: 11 }, (_, i) => ({
          path: `${i}.jpg`,
          type: 'image',
        })),
      ])
    ).resolves.toBe('Telegram Stories supports at most 10 files per post.');

    deps.probeDuration.mockResolvedValue(61);
    await expect(
      provider.checkValidity([[{ path: 'v.mp4', type: 'video' }]])
    ).resolves.toBe('Story videos must be at most 60 seconds long.');

    deps.probeDuration.mockResolvedValue(30);
    await expect(
      provider.checkValidity([
        [
          { path: 'v.mp4', type: 'video' },
          { path: 'p.jpg', type: 'image' },
        ],
      ])
    ).resolves.toBe(true);
  });

  it('rejects captions longer than 2048 visible characters', async () => {
    const { provider, deps } = make();
    const [longPost] = post({}, [{ id: 'a', type: 'image', path: 'x.jpg' }]);

    await expect(
      provider.post(
        '7',
        'bc-1',
        [{ ...longPost, message: 'a'.repeat(2049) }],
        {} as any
      )
    ).rejects.toThrow('2048');
    expect(deps.api.postStory).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, false],
    ['', false],
    ['org-2, org-1', true],
    ['org-2', false],
  ])('TELEGRAM_STORIES_ORG_IDS=%j for org-1 -> %s', (value, expected) => {
    vi.stubEnv('TELEGRAM_STORIES_ORG_IDS', value);
    try {
      expect(make().provider.isAvailableForOrg('org-1')).toBe(expected);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('binds the connection code to the login state of the organization', async () => {
    const { provider, store, deps } = make();
    const { state, codeVerifier } = await provider.generateAuthUrl();
    expect(codeVerifier).toBe(state);

    await store.set(
      'telegram-stories:verified:foreign',
      JSON.stringify({ telegramUserId: 7, businessConnectionId: 'bc-1' })
    );
    await expect(
      provider.authenticate({ code: 'foreign', codeVerifier: 'mine' })
    ).resolves.toBe('Telegram Stories connection expired. Start again.');
    expect(deps.api.getBusinessConnection).not.toHaveBeenCalled();
  });

  it('treats extension-less type-less media as video by file name', async () => {
    const { provider, deps } = make();

    deps.probeDuration.mockResolvedValue(90);
    await expect(
      provider.checkValidity([[{ path: 'https://cdn/clip.MP4' } as any]])
    ).resolves.toBe('Story videos must be at most 60 seconds long.');

    await provider.post(
      '7',
      'bc-1',
      post({}, [{ id: 'v', path: 'https://cdn/clip.mp4' }]),
      {} as any
    );
    expect(deps.prepareVideo).toHaveBeenCalledTimes(1);
    expect(deps.preparePhoto).not.toHaveBeenCalled();
  });

  it('asks for reconnection when Telegram no longer knows the connection', async () => {
    const { provider, deps } = make();
    deps.api.getBusinessConnection.mockRejectedValue(
      new TelegramApiError(
        'Bad Request: business connection not found',
        'getBusinessConnection',
        400
      )
    );

    await expect(
      provider.post('7', 'bc-1', post(), {} as any)
    ).rejects.toMatchObject({ name: 'RefreshToken' });
  });

  it('falls back to a 24-hour lifetime when the owner has no Premium', async () => {
    const { provider, deps } = make();
    deps.api.getBusinessConnection.mockResolvedValue(
      connection({ user: { id: 7, username: 'fedr' } })
    );

    await provider.post(
      '7',
      'bc-1',
      post({ active_period: '172800' }),
      {} as any
    );

    expect(
      deps.api.postStory.mock.calls.map(([p]: any) => p.activePeriod)
    ).toEqual([86400, 86400]);
  });

  it('asks to renew Premium when Telegram refuses a story for it', async () => {
    const { provider, deps } = make();
    deps.api.postStory.mockRejectedValue(
      new TelegramApiError(
        'Bad Request: PREMIUM_ACCOUNT_REQUIRED',
        'postStory',
        400
      )
    );

    await expect(
      provider.post('7', 'bc-1', post(), {} as any)
    ).rejects.toMatchObject({
      name: 'RefreshToken',
      message: expect.stringContaining('Telegram Premium'),
    });
  });
});
