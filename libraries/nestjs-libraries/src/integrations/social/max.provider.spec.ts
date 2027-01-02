import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  evaluateMaxPermissions,
  MaxProvider,
  parseMaxConnectionMessage,
} from './max.provider';
import { MemoryKeyValueStore } from './telegram.kv.store';
import { MaxError } from '@maxhub/max-bot-api';
import { timer } from '@gitroom/helpers/utils/timer';
import {
  getMediaSourceMetadata,
  readMediaSourceBuffer,
} from '@gitroom/helpers/utils/media.source';

vi.mock('@gitroom/helpers/utils/timer', () => ({
  timer: vi.fn(async () => undefined),
}));

vi.mock('@gitroom/helpers/utils/media.source', async (importOriginal) => ({
  ...(await importOriginal()),
  readMediaSourceBuffer: vi.fn(async () => Buffer.from('video-data')),
  getMediaSourceMetadata: vi.fn(async () => ({ size: 10 })),
}));

const makeApi = ({
  updates = [],
  marker,
  member = {
    is_admin: true,
    permissions: ['read_all_messages', 'write'],
  },
}: {
  updates?: unknown[];
  marker?: number;
  member?: { is_admin?: boolean; permissions?: string[] | null };
} = {}) => ({
  getUpdates: vi.fn().mockResolvedValue({ updates, marker }),
  getChat: vi.fn().mockResolvedValue({ chat_id: 321, type: 'chat' }),
  getChatMembership: vi.fn().mockResolvedValue(member),
  getMessage: vi.fn(),
  uploadVideo: vi.fn().mockResolvedValue({
    toJson: () => ({ type: 'video', payload: { token: 'video-token' } }),
  }),
  uploadImage: vi.fn(),
  raw: { post: vi.fn() },
});

describe('MAX connection command', () => {
  it('accepts only an exact connect command', () => {
    expect(parseMaxConnectionMessage('/connect nonce_123')).toEqual({
      nonce: 'nonce_123',
    });
    expect(parseMaxConnectionMessage('/connect nonce_1234')).toEqual({
      nonce: 'nonce_1234',
    });
    expect(parseMaxConnectionMessage('/connect nonce_123 extra')).toBeNull();
    expect(parseMaxConnectionMessage(' /connect nonce_123')).toBeNull();
    // phones add a space or a line break after a pasted text
    expect(parseMaxConnectionMessage('/connect nonce_123 \n')).toEqual({
      nonce: 'nonce_123',
    });
  });
});

describe('MAX connection permissions', () => {
  it('requires administrator status', () => {
    expect(
      evaluateMaxPermissions({
        is_admin: false,
        permissions: ['read_all_messages', 'write'],
      })
    ).toBe('bot_not_admin');
  });

  it.each([['write'], ['read_all_messages'], null])(
    'requires read and write permissions (%s)',
    (permissions) => {
      expect(evaluateMaxPermissions({ is_admin: true, permissions })).toBe(
        'missing_permissions'
      );
    }
  );

  it('accepts an administrator with both permissions', () => {
    expect(
      evaluateMaxPermissions({
        is_admin: true,
        permissions: ['read_all_messages', 'write'],
      })
    ).toBe('ready');
  });
});

describe('MAX connection discovery', () => {
  it('waits while the command has not been posted', async () => {
    const api = makeApi({ marker: 77 });

    await expect(
      new MaxProvider(api as any, new MemoryKeyValueStore()).getBotId({
        word: 'nonce_123',
      })
    ).resolves.toEqual({ status: 'waiting' });
  });

  it('discovers and verifies an exact command', async () => {
    const api = makeApi({
      updates: [
        {
          message: {
            body: { text: '/connect nonce_123' },
            recipient: { chat_id: 321 },
          },
        },
      ],
    });

    await expect(
      new MaxProvider(api as any, new MemoryKeyValueStore()).getBotId({
        word: 'nonce_123',
      })
    ).resolves.toEqual({ status: 'ready', chatId: 321 });
  });

  it('does not accept a near nonce match', async () => {
    const api = makeApi({
      updates: [
        {
          message: {
            body: { text: '/connect nonce_1234' },
            recipient: { chat_id: 321 },
          },
        },
      ],
    });

    await expect(
      new MaxProvider(api as any, new MemoryKeyValueStore()).getBotId({
        word: 'nonce_123',
      })
    ).resolves.toEqual({ status: 'waiting' });
    expect(api.getChatMembership).not.toHaveBeenCalled();
  });

  it.each([
    [
      { is_admin: false, permissions: ['read_all_messages', 'write'] },
      'bot_not_admin',
    ],
    [{ is_admin: true, permissions: ['write'] }, 'missing_permissions'],
  ])('returns a recoverable permission status', async (member, status) => {
    const api = makeApi({
      member,
      updates: [
        {
          message: {
            body: { text: '/connect nonce_123' },
            recipient: { chat_id: 321 },
          },
        },
      ],
    });

    await expect(
      new MaxProvider(api as any, new MemoryKeyValueStore()).getBotId({
        word: 'nonce_123',
      })
    ).resolves.toEqual({ status, candidateChatId: 321 });
  });

  const connectUpdate = (
    nonce: string,
    chatId: number,
    chatType = 'channel'
  ) => ({
    message: {
      body: { text: `/connect ${nonce}` },
      recipient: { chat_id: chatId, chat_type: chatType },
    },
  });

  it('keeps waiting for the channel when the command came to the bot', async () => {
    const api = makeApi({ updates: [connectUpdate('nonce_123', 9, 'dialog')] });
    const provider = new MaxProvider(api as any, new MemoryKeyValueStore());

    await expect(provider.getBotId({ word: 'nonce_123' })).resolves.toEqual({
      status: 'waiting',
      sentToDialog: true,
    });
    expect(api.getChatMembership).not.toHaveBeenCalled();

    api.getUpdates.mockResolvedValue({
      updates: [connectUpdate('nonce_123', 321)],
    });
    await expect(provider.getBotId({ word: 'nonce_123' })).resolves.toEqual({
      status: 'ready',
      chatId: 321,
    });
  });

  it('gives each of two parallel connections its own chat', async () => {
    const api = makeApi();
    api.getUpdates
      .mockResolvedValueOnce({
        updates: [connectUpdate('first', 1), connectUpdate('second', 2)],
        marker: 5,
      })
      .mockResolvedValue({ updates: [], marker: 5 });
    const store = new MemoryKeyValueStore();

    await expect(
      new MaxProvider(api as any, store).getBotId({ word: 'first' })
    ).resolves.toEqual({ status: 'ready', chatId: 1 });
    await expect(
      new MaxProvider(api as any, store).getBotId({ word: 'second' })
    ).resolves.toEqual({ status: 'ready', chatId: 2 });
  });

  it('connects after the rights are fixed, without a new command', async () => {
    const api = makeApi({ member: { is_admin: false, permissions: null } });
    api.getUpdates
      .mockResolvedValueOnce({ updates: [connectUpdate('nonce_123', 321)] })
      .mockResolvedValue({ updates: [] });
    const provider = new MaxProvider(api as any, new MemoryKeyValueStore());
    await expect(provider.getBotId({ word: 'nonce_123' })).resolves.toEqual({
      status: 'bot_not_admin',
      candidateChatId: 321,
    });

    api.getChatMembership.mockResolvedValue({
      is_admin: true,
      permissions: ['read_all_messages', 'write'],
    });
    await expect(provider.getBotId({ word: 'nonce_123' })).resolves.toEqual({
      status: 'ready',
      chatId: 321,
    });
  });

  it('rechecks a candidate without fetching updates', async () => {
    const api = makeApi({
      member: { is_admin: false, permissions: ['read_all_messages', 'write'] },
      updates: [connectUpdate('nonce_123', 321)],
    });
    const provider = new MaxProvider(api as any, new MemoryKeyValueStore());
    await provider.getBotId({ word: 'nonce_123' });
    api.getChatMembership.mockResolvedValue({
      is_admin: true,
      permissions: ['read_all_messages', 'write'],
    });
    api.getUpdates.mockClear();

    await expect(
      provider.getBotId({ word: 'nonce_123', chatId: 321 })
    ).resolves.toEqual({ status: 'ready', chatId: 321 });
    expect(api.getUpdates).not.toHaveBeenCalled();
  });

  it('does not recheck a chat that never posted the nonce', async () => {
    const api = makeApi();

    await expect(
      new MaxProvider(api as any, new MemoryKeyValueStore()).getBotId({
        word: 'nonce_123',
        chatId: 321,
      })
    ).resolves.toEqual({ status: 'waiting' });
    expect(api.getChatMembership).not.toHaveBeenCalled();
  });

  it('authenticates only the chat that posted the nonce, once', async () => {
    const api = makeApi({ updates: [connectUpdate('nonce_123', 321)] });
    const provider = new MaxProvider(api as any, new MemoryKeyValueStore());
    const { state, codeVerifier } = await provider.generateAuthUrl();
    expect(codeVerifier).toBe(state);
    await provider.getBotId({ word: 'nonce_123' });

    await expect(
      provider.authenticate({ code: '999', codeVerifier: 'nonce_123' })
    ).resolves.toBe('MAX connection expired. Start again.');

    await provider.getBotId({ word: 'nonce_123' });
    await expect(
      provider.authenticate({ code: '321', codeVerifier: 'nonce_123' })
    ).resolves.toMatchObject({ accessToken: '321' });
    await expect(
      provider.authenticate({ code: '321', codeVerifier: 'nonce_123' })
    ).resolves.toBe('MAX connection expired. Start again.');
  });

  it('connects a command found earlier while the queue fails', async () => {
    const api = makeApi({ member: { is_admin: false, permissions: null } });
    api.getUpdates
      .mockResolvedValueOnce({ updates: [connectUpdate('nonce_123', 321)] })
      .mockRejectedValue(new Error('MAX unavailable'));
    const provider = new MaxProvider(api as any, new MemoryKeyValueStore());
    await provider.getBotId({ word: 'nonce_123' });
    api.getChatMembership.mockResolvedValue({
      is_admin: true,
      permissions: ['read_all_messages', 'write'],
    });

    await expect(provider.getBotId({ word: 'nonce_123' })).resolves.toEqual({
      status: 'ready',
      chatId: 321,
    });
  });

  it('does not wait forever for the rights of the bot', async () => {
    vi.useFakeTimers();
    try {
      const api = makeApi({ updates: [connectUpdate('nonce_123', 321)] });
      api.getChat.mockReturnValue(new Promise(() => undefined));
      const result = new MaxProvider(
        api as any,
        new MemoryKeyValueStore()
      ).getBotId({ word: 'nonce_123' });
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(result).resolves.toEqual({ status: 'max_error' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns a recoverable status when MAX fails', async () => {
    const api = makeApi();
    api.getUpdates.mockRejectedValueOnce(new Error('MAX unavailable'));

    await expect(
      new MaxProvider(api as any, new MemoryKeyValueStore()).getBotId({
        word: 'nonce_123',
      })
    ).resolves.toEqual({ status: 'max_error' });
  });
});

describe('MAX analytics', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns post views dated today', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-27T12:00:00Z'));
    const api = makeApi();
    api.getMessage.mockResolvedValue({
      body: { mid: 'mid.1' },
      stat: { views: 42 },
    });

    await expect(
      new MaxProvider(api as any).postAnalytics('321', '321', 'mid.1', 7)
    ).resolves.toEqual([
      {
        label: 'Views',
        percentageChange: 0,
        data: [{ total: '42', date: '2026-10-27' }],
      },
    ]);
    expect(api.getMessage).toHaveBeenCalledWith('mid.1');
  });

  it('returns no post analytics without view stats', async () => {
    const api = makeApi();
    api.getMessage.mockResolvedValue({ body: { mid: 'mid.1' } });

    await expect(
      new MaxProvider(api as any).postAnalytics('321', '321', 'mid.1', 7)
    ).resolves.toEqual([]);
  });

  it('returns no post analytics when MAX fails', async () => {
    const api = makeApi();
    api.getMessage.mockRejectedValue(new Error('MAX unavailable'));

    await expect(
      new MaxProvider(api as any).postAnalytics('321', '321', 'mid.1', 7)
    ).resolves.toEqual([]);
  });

  it('returns no post analytics when MAX does not answer', async () => {
    vi.useFakeTimers();
    const api = makeApi();
    api.getMessage.mockReturnValue(new Promise(() => undefined));

    const result = new MaxProvider(api as any).postAnalytics(
      '321',
      '321',
      'mid.1',
      7
    );
    await vi.advanceTimersByTimeAsync(10000);

    await expect(result).resolves.toEqual([]);
  });

  it('returns channel subscribers from the stored chat id', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-27T12:00:00Z'));
    const api = makeApi();
    api.getChat.mockResolvedValue({ chat_id: 321, participants_count: 1500 });

    await expect(
      new MaxProvider(api as any).analytics('321', '321', 7)
    ).resolves.toEqual([
      {
        label: 'Subscribers',
        percentageChange: 0,
        data: [{ total: '1500', date: '2026-10-27' }],
      },
    ]);
    expect(api.getChat).toHaveBeenCalledWith(321);
  });

  it('throws when MAX fails so the empty result is not cached', async () => {
    const api = makeApi();
    api.getChat.mockRejectedValue(new Error('chat.not.found'));

    await expect(
      new MaxProvider(api as any).analytics('321', '321', 7)
    ).rejects.toThrow('chat.not.found');
  });
});

describe('MAX video publishing', () => {
  const notReady = () =>
    new MaxError(400, {
      code: 'attachment.not.ready',
      message: 'Key: errors.process.attachment.video.not.processed',
    });
  const videoPost = [
    {
      id: 'postiz-post',
      message: '<p>Hello MAX</p>',
      settings: {},
      media: [{ type: 'video', path: 'https://media.example/clip.mp4' }],
    },
  ] as any;

  afterEach(() => {
    vi.mocked(timer).mockClear();
  });

  it('accepts video media', async () => {
    await expect(
      new MaxProvider(makeApi() as any).checkValidity([
        [{ path: 'clip.mp4', type: 'video' }],
      ])
    ).resolves.toBe(true);
  });

  it('refuses a video over 250 MB when saving and before the upload', async () => {
    const tooLarge =
      'MAX принимает видео до 250 МБ. Сожмите файл или уберите его из поста.';
    const api = makeApi();
    const provider = new MaxProvider(api as any);
    vi.mocked(getMediaSourceMetadata).mockRejectedValueOnce(
      new Error('Remote media is too large')
    );
    vi.mocked(readMediaSourceBuffer).mockRejectedValueOnce(
      new Error('Media source is too large')
    );

    await expect(
      provider.checkValidity([[{ path: 'clip.mp4', type: 'video' }]])
    ).resolves.toBe(tooLarge);
    await expect(
      provider.post('chat-link', '321', videoPost)
    ).rejects.toMatchObject({ type: 'bad_body', message: tooLarge });

    expect(getMediaSourceMetadata).toHaveBeenLastCalledWith(
      expect.any(String),
      { maxBytes: 250 * 1024 * 1024 }
    );
    expect(api.uploadVideo).not.toHaveBeenCalled();
    expect(api.raw.post).not.toHaveBeenCalled();
  });

  it('does not block saving when the video size can not be read', async () => {
    vi.mocked(getMediaSourceMetadata).mockRejectedValueOnce(
      new Error('Remote media request failed with 405')
    );
    await expect(
      new MaxProvider(makeApi() as any).checkValidity([
        [{ path: 'clip.mp4', type: 'video' }],
      ])
    ).resolves.toBe(true);
  });

  it('retries the send while the uploaded video is processing', async () => {
    const api = makeApi();
    api.raw.post
      .mockRejectedValueOnce(notReady())
      .mockRejectedValueOnce(notReady())
      .mockResolvedValueOnce({ message: { body: { mid: 'mid.42' } } });

    await expect(
      new MaxProvider(api as any).post('chat-link', '321', videoPost)
    ).resolves.toEqual([
      {
        id: 'postiz-post',
        postId: 'mid.42',
        releaseURL: 'https://max.ru/chat-link',
        status: 'completed',
      },
    ]);
    expect(api.uploadVideo).toHaveBeenCalledTimes(1);
    expect(api.raw.post).toHaveBeenCalledTimes(3);
    expect(api.raw.post).toHaveBeenCalledWith('messages', {
      query: { chat_id: 321 },
      body: {
        text: 'Hello MAX',
        format: 'html',
        attachments: [{ type: 'video', payload: { token: 'video-token' } }],
      },
    });
    expect(vi.mocked(timer).mock.calls).toEqual([[1000], [2000]]);
  });

  it('gives up after the bounded wait for video processing', async () => {
    const api = makeApi();
    api.raw.post.mockRejectedValue(notReady());

    await expect(
      new MaxProvider(api as any).post('chat-link', '321', videoPost)
    ).rejects.toMatchObject({ code: 'attachment.not.ready' });
    const waited = vi
      .mocked(timer)
      .mock.calls.reduce((total, [ms]) => total + ms, 0);
    expect(waited).toBeGreaterThanOrEqual(60000);
    expect(waited).toBeLessThanOrEqual(90000);
    expect(api.raw.post).toHaveBeenCalledTimes(
      vi.mocked(timer).mock.calls.length + 1
    );
  });

  it('does not retry other MAX errors', async () => {
    const api = makeApi();
    const forbidden = new MaxError(403, {
      code: 'chat.denied',
      message: 'Bot is not admin',
    });
    api.raw.post.mockRejectedValue(forbidden);

    await expect(
      new MaxProvider(api as any).post('chat-link', '321', videoPost)
    ).rejects.toBe(forbidden);
    expect(api.raw.post).toHaveBeenCalledTimes(1);
    expect(timer).not.toHaveBeenCalled();
  });

  it('fails a post over the MAX text limit with the reason', async () => {
    const api = makeApi();
    api.raw.post.mockRejectedValue(
      new MaxError(400, {
        code: 'proto.payload',
        message: "Field 'text' size (5598) must be at most 4000",
      })
    );

    await expect(
      new MaxProvider(api as any).post('chat-link', '321', videoPost)
    ).rejects.toMatchObject({
      type: 'bad_body',
      nonRetryable: true,
      message:
        'Пост длиннее лимита MAX: 5598 из 4000 знаков с учётом форматирования. MAX считает не только видимый текст, но и адреса ссылок и выделение жирным. Сократите текст, уберите часть ссылок или выделений либо разбейте пост на несколько.',
      details: [
        expect.objectContaining({ identifier: 'max-error', status: 400 }),
      ],
    });
    expect(api.raw.post).toHaveBeenCalledTimes(1);
  });

  it('does not retry network failures', async () => {
    const api = makeApi();
    api.raw.post.mockRejectedValue(new Error('fetch failed'));

    await expect(
      new MaxProvider(api as any).post('chat-link', '321', videoPost)
    ).rejects.toThrow('fetch failed');
    expect(api.raw.post).toHaveBeenCalledTimes(1);
  });
});

describe('MAX text formatting', () => {
  it('sends italic and strikethrough as MAX HTML', async () => {
    const api = makeApi();
    api.raw.post.mockResolvedValueOnce({ message: { body: { mid: 'mid.7' } } });

    await new MaxProvider(api as any).post('chat-link', '321', [
      {
        id: 'postiz-post',
        message: '<p><b>bold</b> <i>italic</i> <s>struck</s> <u>under</u></p>',
        settings: {},
        media: [],
      },
    ] as any);

    expect(api.raw.post).toHaveBeenCalledWith('messages', {
      query: { chat_id: 321 },
      body: {
        text: '<b>bold</b> <i>italic</i> <s>struck</s> <u>under</u>',
        format: 'html',
      },
    });
  });
});

describe('MAX long posts', () => {
  const paragraph = (letter: string) => letter.repeat(2_500);
  const longPost = [
    {
      id: 'postiz-post',
      message: `<p>${paragraph('a')}</p><p>${paragraph('b')}</p>`,
      settings: {},
      media: [{ type: 'video', path: 'https://media.example/clip.mp4' }],
    },
  ] as any;
  const sent = (mid: string) => ({ message: { body: { mid } } });

  it('sends the parts in order with the media in the first one', async () => {
    const api = makeApi();
    api.raw.post
      .mockResolvedValueOnce(sent('mid.1'))
      .mockResolvedValueOnce(sent('mid.2'));

    await expect(
      new MaxProvider(api as any).post('chat-link', '321', longPost)
    ).resolves.toEqual([expect.objectContaining({ postId: 'mid.1' })]);
    expect(api.raw.post.mock.calls).toEqual([
      [
        'messages',
        {
          query: { chat_id: 321 },
          body: {
            text: paragraph('a'),
            format: 'html',
            attachments: [{ type: 'video', payload: { token: 'video-token' } }],
          },
        },
      ],
      [
        'messages',
        {
          query: { chat_id: 321 },
          body: { text: paragraph('b'), format: 'html' },
        },
      ],
    ]);
  });

  it('replies with the first part of a long comment', async () => {
    const api = makeApi();
    api.raw.post.mockResolvedValue(sent('mid.3'));

    await new MaxProvider(api as any).comment(
      'chat-link',
      'mid.1',
      undefined,
      '321',
      longPost,
      {} as any
    );
    expect(
      api.raw.post.mock.calls.map(([, { body }]: any) => body.link)
    ).toEqual([{ type: 'reply', mid: 'mid.1' }, undefined]);
  });

  it.each([
    ['a network failure', new Error('fetch failed'), 'fetch failed'],
    [
      'a MAX refusal',
      new MaxError(429, { code: 'too.many.requests', message: 'Slow down' }),
      'Slow down',
    ],
  ])(
    'fails for good after %s of the second part',
    async (_name, error, reason) => {
      const api = makeApi();
      api.raw.post
        .mockResolvedValueOnce(sent('mid.1'))
        .mockRejectedValueOnce(error);

      const failure = await new MaxProvider(api as any)
        .post('chat-link', '321', longPost)
        .catch((err) => err);
      expect(failure).toMatchObject({ type: 'bad_body', nonRetryable: true });
      expect(failure.message).toContain('опубликовано сообщений — 1 из 2');
      expect(failure.message).toContain(reason);
      expect(api.raw.post).toHaveBeenCalledTimes(2);
    }
  );

  it('sends nothing when a part can not fit', async () => {
    const api = makeApi();

    await expect(
      new MaxProvider(api as any).post('chat-link', '321', [
        {
          ...longPost[0],
          message: `${paragraph('a')} <a href="https://example.com/${'a'.repeat(
            4_000
          )}">x</a>`,
        },
      ])
    ).rejects.toMatchObject({ type: 'bad_body', nonRetryable: true });
    expect(api.uploadVideo).not.toHaveBeenCalled();
    expect(api.raw.post).not.toHaveBeenCalled();
  });
});
