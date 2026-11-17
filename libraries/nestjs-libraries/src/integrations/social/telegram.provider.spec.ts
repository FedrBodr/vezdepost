import { beforeEach, describe, expect, it, vi } from 'vitest';

const moduleBot = vi.hoisted(() => ({
  sendPhoto: vi.fn(() => {
    throw new Error('module-level Telegram bot was used');
  }),
  sendMediaGroup: vi.fn(() => {
    throw new Error('module-level Telegram bot was used');
  }),
  sendMessage: vi.fn(() => {
    throw new Error('module-level Telegram bot was used');
  }),
}));

vi.mock('node-telegram-bot-api', () => ({
  default: vi.fn(() => moduleBot),
}));

vi.mock(
  '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface',
  () => ({})
);
vi.mock('@gitroom/nestjs-libraries/services/make.is', () => ({
  makeId: vi.fn(() => 'id'),
}));
vi.mock('@gitroom/nestjs-libraries/integrations/social.abstract', () => ({
  SocialAbstract: class {},
}));
const callTelegramApiMock = vi.hoisted(() => vi.fn());
const callTelegramApiMultipartMock = vi.hoisted(() => vi.fn());
vi.mock(
  '@gitroom/nestjs-libraries/integrations/social/telegram.rich.api',
  async () => ({
    callTelegramApi: callTelegramApiMock,
    callTelegramApiMultipart: callTelegramApiMultipartMock,
    TelegramApiError: (
      await vi.importActual<typeof import('./telegram.rich.api')>(
        './telegram.rich.api'
      )
    ).TelegramApiError,
  })
);
vi.mock('@gitroom/helpers/utils/timer', () => ({
  timer: vi.fn(() => Promise.resolve()),
}));
const readOrFetchMock = vi.hoisted(() => vi.fn());
vi.mock('@gitroom/helpers/utils/read.or.fetch', () => ({
  readOrFetch: readOrFetchMock,
}));
vi.mock(
  '@gitroom/helpers/utils/telegram.constraints',
  () => import('../../../../helpers/src/utils/telegram.constraints')
);

import {
  evaluateTelegramPermissions,
  parseTelegramConnectionMessage,
  parseTelegramCount,
  parseTelegramPostWidget,
  TelegramProvider,
} from './telegram.provider';
import { MemoryKeyValueStore } from './telegram.kv.store';
import { TelegramUpdatesHub } from './telegram.updates.hub';
import { TelegramApiError } from './telegram.rich.api';

const richRejection = () =>
  new TelegramApiError(
    'RICH_MESSAGE_PHOTO_NO_MEDIA_FOUND',
    'sendRichMessage',
    400
  );

const media = [{ id: 'media', path: 'https://cdn.test/photo.jpg' }];
const albumMedia = [
  ...media,
  { id: 'media-2', path: 'https://cdn.test/photo-2.jpg' },
];
const mediaItems = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `media-${index}`,
    path: `https://cdn.test/photo-${index}.jpg`,
  }));
const details = (message: string, files = media) => [
  { id: 'post-1', message, media: files, settings: {} } as any,
];

const makeBot = () => {
  const calls: string[] = [];
  let albumNumber = 0;
  const bot = {
    sendPhoto: vi.fn(
      async (
        _chat: string,
        _media: string,
        options: { caption?: string; reply_to_message_id?: number }
      ) => {
        calls.push(`photo:${String(options.caption)}`);
        return { message_id: 41 };
      }
    ),
    sendMediaGroup: vi.fn(
      async (
        _chat: string,
        group: Array<{ caption?: string }>,
        _options?: { reply_to_message_id?: number }
      ) => {
        calls.push(`album:${String(group[0].caption)}`);
        return [{ message_id: 51 + albumNumber++ * 10 }];
      }
    ),
    sendMessage: vi.fn(
      async (
        _chat: string,
        text: string,
        _options?: { parse_mode?: string; reply_to_message_id?: number }
      ) => {
        calls.push(`text:${text}`);
        return { message_id: 42 };
      }
    ),
  };

  return { calls, bot };
};

describe('TelegramProvider media captions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('TELEGRAM_TOKEN', 'test-token');
  });

  describe('rich messages', () => {
    beforeEach(() => {
      callTelegramApiMock.mockReset();
      callTelegramApiMock.mockResolvedValue({ message_id: 77 });
    });

    it('sends the main post through sendRichMessage and skips legacy transports', async () => {
      const { bot } = makeBot();
      const provider = new TelegramProvider(bot as any);

      const result = await provider.post(
        'channel',
        '-1001',
        details('<p>Hello <b>world</b></p>', [])
      );

      expect(callTelegramApiMock).toHaveBeenCalledTimes(1);
      expect(callTelegramApiMock).toHaveBeenCalledWith(
        'test-token',
        'sendRichMessage',
        {
          chat_id: '-1001',
          rich_message: JSON.stringify({ html: '<p>Hello <b>world</b></p>' }),
        }
      );
      expect(bot.sendMessage).not.toHaveBeenCalled();
      expect(bot.sendPhoto).not.toHaveBeenCalled();
      expect(result[0].postId).toBe('77');
    });

    it('declares a photo in rich_message.media and references it via tg://photo', async () => {
      const { bot } = makeBot();
      const provider = new TelegramProvider(bot as any);

      await provider.post(
        'channel',
        '-1001',
        details('<img src="https://cdn.test/photo.jpg"/>\n\n<p>Body</p>', [
          { id: 'media', type: 'image', path: 'https://cdn.test/photo.jpg' },
        ])
      );

      expect(callTelegramApiMock).toHaveBeenCalledTimes(1);
      const [token, method, payload] = callTelegramApiMock.mock.calls[0];
      expect(token).toBe('test-token');
      expect(method).toBe('sendRichMessage');
      const rich = JSON.parse(payload.rich_message);
      expect(rich.media).toEqual([
        {
          id: 'p0',
          media: { type: 'photo', media: 'https://cdn.test/photo.jpg' },
        },
      ]);
      expect(rich.html).toContain('tg://photo?id=p0');
      expect(rich.html).not.toContain('https://cdn.test/photo.jpg');
      expect(bot.sendPhoto).not.toHaveBeenCalled();
      expect(bot.sendMessage).not.toHaveBeenCalled();
    });

    it('uploads photos stored in our uploads instead of letting Telegram fetch them', async () => {
      vi.stubEnv('STORAGE_PROVIDER', 'local');
      vi.stubEnv('FRONTEND_URL', 'https://app.test');
      vi.stubEnv('UPLOAD_DIRECTORY', '/uploads');
      readOrFetchMock.mockResolvedValue(Buffer.from('PNG'));
      callTelegramApiMultipartMock.mockResolvedValue({ message_id: 78 });
      const { bot } = makeBot();
      const provider = new TelegramProvider(bot as any);
      const ownPhoto = 'https://app.test/uploads/2026/10/30/photo.png';

      const result = await provider.post(
        'channel',
        '-1001',
        details('<p>Body</p>', [
          { id: 'own', type: 'image', path: ownPhoto },
          { id: 'cdn', type: 'image', path: 'https://cdn.test/photo.jpg' },
        ])
      );

      expect(callTelegramApiMock).not.toHaveBeenCalled();
      expect(readOrFetchMock).toHaveBeenCalledWith(ownPhoto);
      const [token, method, fields, files] =
        callTelegramApiMultipartMock.mock.calls[0];
      expect(token).toBe('test-token');
      expect(method).toBe('sendRichMessage');
      expect(fields.chat_id).toBe('-1001');
      expect(JSON.parse(fields.rich_message).media).toEqual([
        { id: 'p0', media: { type: 'photo', media: 'attach://p0' } },
        {
          id: 'p1',
          media: { type: 'photo', media: 'https://cdn.test/photo.jpg' },
        },
      ]);
      expect(files).toEqual([
        {
          field: 'p0',
          filename: 'photo.png',
          contentType: 'image/png',
          data: Buffer.from('PNG'),
        },
      ]);
      expect(bot.sendPhoto).not.toHaveBeenCalled();
      expect(result[0].postId).toBe('78');
    });

    it('falls back to the legacy transport when the rich call fails', async () => {
      callTelegramApiMock.mockRejectedValue(richRejection());
      const { bot } = makeBot();
      const provider = new TelegramProvider(bot as any);

      const result = await provider.post(
        'channel',
        '-1001',
        details('<h1>Title</h1>\n\n<p><b>Body</b></p>', [])
      );

      expect(bot.sendMessage).toHaveBeenCalledTimes(1);
      expect(bot.sendMessage).toHaveBeenCalledWith(
        '-1001',
        'Title\n\n<b>Body</b>',
        { parse_mode: 'HTML' }
      );
      expect(result[0].postId).toBe('42');
    });

    it('retries a network failure as a rich message instead of falling back', async () => {
      callTelegramApiMock
        .mockRejectedValueOnce(
          new Error('connect ETIMEDOUT 149.154.166.110:443')
        )
        .mockRejectedValueOnce(
          new TelegramApiError('Too Many Requests', 'sendRichMessage', 429)
        )
        .mockResolvedValueOnce({ message_id: 77 });
      const { bot } = makeBot();
      const provider = new TelegramProvider(bot as any);

      const result = await provider.post(
        'channel',
        '-1001',
        details('<p>Body</p>', [])
      );

      expect(callTelegramApiMock).toHaveBeenCalledTimes(3);
      expect(bot.sendMessage).not.toHaveBeenCalled();
      expect(result[0].postId).toBe('77');
    });

    it('throws after three failed rich attempts without using the legacy transport', async () => {
      callTelegramApiMock.mockRejectedValue(
        new Error('connect ETIMEDOUT 149.154.166.110:443')
      );
      const { bot } = makeBot();
      const provider = new TelegramProvider(bot as any);

      await expect(
        provider.post('channel', '-1001', details('<p>Body</p>', []))
      ).rejects.toThrow('ETIMEDOUT');

      expect(callTelegramApiMock).toHaveBeenCalledTimes(3);
      expect(bot.sendMessage).not.toHaveBeenCalled();
    });

    it('falls back to the legacy transport when no bot token is configured', async () => {
      vi.stubEnv('TELEGRAM_TOKEN', '');
      const { bot } = makeBot();
      const provider = new TelegramProvider(bot as any);

      await provider.post('channel', '-1001', details('<p>text</p>', []));

      expect(callTelegramApiMock).not.toHaveBeenCalled();
      expect(bot.sendMessage).toHaveBeenCalled();
    });

    it('falls back to the legacy transport for local-file media', async () => {
      const { calls, bot } = makeBot();
      const provider = new TelegramProvider(bot as any);

      await provider.post(
        'channel',
        '-1001',
        details('caption', [
          { id: 'media', path: '/var/postiz/uploads/2026/08/21/photo.jpg' },
        ])
      );

      expect(callTelegramApiMock).not.toHaveBeenCalled();
      expect(calls).toEqual(['photo:caption']);
      expect(bot.sendPhoto).toHaveBeenCalled();
    });

    it('keeps the legacy transport for comments', async () => {
      const { bot } = makeBot();
      const provider = new TelegramProvider(bot as any);

      await provider.comment(
        'channel',
        '1',
        undefined,
        '-1001',
        details('reply', []),
        {} as any
      );
      expect(callTelegramApiMock).not.toHaveBeenCalled();
    });
  });

  it('sends a 4096-character text-only post as one rich message', async () => {
    const { bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const text = 'x'.repeat(4096);

    const result = await provider.post('channel', '-1001', details(text, []));

    expect(callTelegramApiMock).toHaveBeenCalledTimes(1);
    expect(callTelegramApiMock).toHaveBeenCalledWith(
      'test-token',
      'sendRichMessage',
      {
        chat_id: '-1001',
        rich_message: JSON.stringify({ html: text }),
      }
    );
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(bot.sendPhoto).not.toHaveBeenCalled();
    expect(bot.sendMediaGroup).not.toHaveBeenCalled();
    expect(result[0].postId).toBe('77');
    expect(result[0].releaseURL).toContain('/77');
  });

  it('safely normalizes text again before Telegram HTML parse mode', async () => {
    callTelegramApiMock.mockRejectedValue(richRejection());
    const { bot } = makeBot();
    const provider = new TelegramProvider(bot as any);

    await provider.post(
      'channel',
      '-1001',
      details('AT&T < launch > &copy; &lt;b&gt;literal&lt;/b&gt; &nbsp;', [])
    );

    expect(bot.sendMessage).toHaveBeenCalledWith(
      '-1001',
      'AT&amp;T &lt; launch &gt; © &lt;b&gt;literal&lt;/b&gt; &#160;',
      { parse_mode: 'HTML' }
    );
  });

  it('keeps short text attached to a single media item', async () => {
    const { calls, bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const shortText = 'short text';

    await provider.post('channel', '-1001', details(shortText));

    expect(calls).toEqual([`photo:${shortText}`]);
  });

  it.each([
    'https://cdn.test/photo.jpg',
    '/var/postiz/uploads/2026/08/21/photo.jpg',
  ])(
    'passes a local or remote media source through byte-identically: %s',
    async (path) => {
      const { bot } = makeBot();
      const provider = new TelegramProvider(bot as any);

      await provider.post(
        'channel',
        '-1001',
        details('caption', [{ id: 'media', path }])
      );

      expect(bot.sendPhoto).toHaveBeenCalledWith(
        '-1001',
        path,
        expect.objectContaining({ caption: 'caption' }),
        expect.objectContaining({ filename: 'photo.jpg' })
      );
    }
  );

  it('sends captionless single media before the full long text', async () => {
    const { calls, bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const longText = 'x'.repeat(1025);

    const result = await provider.post('channel', '-1001', details(longText));

    expect(calls).toEqual(['photo:undefined', `text:${longText}`]);
    expect(result[0].postId).toBe('41');
    expect(result[0].releaseURL).toContain('/41');
  });

  it('uses visible text length when deciding whether to split text', async () => {
    const { calls, bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const formattedText = `<strong>${'x'.repeat(1024)}</strong>`;
    const normalizedText = `<b>${'x'.repeat(1024)}</b>`;

    await provider.post('channel', '-1001', details(formattedText));

    expect(calls).toEqual([`photo:${normalizedText}`]);
  });

  it('keeps 1024 entity-encoded visible characters attached', async () => {
    const { calls, bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const entityText = '&amp;'.repeat(1024);

    await provider.post('channel', '-1001', details(entityText));

    expect(calls).toEqual([`photo:${entityText}`]);
  });

  it('splits 1025 entity-encoded visible characters', async () => {
    const { calls, bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const entityText = '&amp;'.repeat(1025);

    await provider.post('channel', '-1001', details(entityText));

    expect(calls).toEqual(['photo:undefined', `text:${entityText}`]);
  });

  it('uses UTF-16 length for numeric entity caption boundaries', async () => {
    const attached = makeBot();
    const split = makeBot();
    const boundaryText = '&#128512;'.repeat(512);
    const overBoundaryText = '&#x1F600;'.repeat(513);

    await new TelegramProvider(attached.bot as any).post(
      'channel',
      '-1001',
      details(boundaryText)
    );
    await new TelegramProvider(split.bot as any).post(
      'channel',
      '-1001',
      details(overBoundaryText)
    );

    expect(attached.calls).toEqual([`photo:${'😀'.repeat(512)}`]);
    expect(split.calls).toEqual([
      'photo:undefined',
      `text:${'😀'.repeat(513)}`,
    ]);
  });

  it('counts anchor labels rather than URLs', async () => {
    const { calls, bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const link = `<a href="https://example.com/${'x'.repeat(
      1100
    )}">short label</a>`;

    await provider.post('channel', '-1001', details(link));

    expect(calls).toEqual([`photo:${link}`]);
  });

  it('keeps short text attached to the first album item', async () => {
    const { calls, bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const shortText = 'short text';

    await provider.post('channel', '-1001', details(shortText, albumMedia));

    expect(calls).toEqual([`album:${shortText}`]);
  });

  it('sends a captionless album before the full long text', async () => {
    const { calls, bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const longText = 'x'.repeat(1025);

    const result = await provider.post(
      'channel',
      '-1001',
      details(longText, albumMedia)
    );

    expect(calls).toEqual(['album:undefined', `text:${longText}`]);
    expect(result[0].postId).toBe('51');
    expect(result[0].releaseURL).toContain('/51');
  });

  it('finishes every media group before text and retains the first group ID', async () => {
    const { calls, bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const longText = 'x'.repeat(1025);

    const result = await provider.post(
      'channel',
      '-1001',
      details(longText, mediaItems(11))
    );

    expect(calls).toEqual([
      'album:undefined',
      'album:undefined',
      `text:${longText}`,
    ]);
    expect(result[0].postId).toBe('51');
    expect(result[0].releaseURL).toContain('/51');
  });

  it.each([
    [11, [9, 2]],
    [21, [10, 9, 2]],
  ] as const)(
    'keeps every Telegram album within the 2-to-10 item transport contract for %i media',
    async (count, expectedGroupSizes) => {
      const { bot } = makeBot();
      const provider = new TelegramProvider(bot as any);

      await provider.post(
        'channel',
        '-1001',
        details('album', mediaItems(count))
      );

      const groupSizes = bot.sendMediaGroup.mock.calls.map(
        ([, group]) => group.length
      );
      expect(groupSizes).toEqual(expectedGroupSizes);
      expect(groupSizes.every((size) => size >= 2 && size <= 10)).toBe(true);
    }
  );

  it('does not send text when a later media group fails', async () => {
    const { calls, bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const mediaError = new Error('second media group failed');
    bot.sendMediaGroup
      .mockImplementationOnce(async (_chat, group) => {
        calls.push(`album:${String(group[0].caption)}`);
        return [{ message_id: 51 }];
      })
      .mockImplementationOnce(async (_chat, group) => {
        calls.push(`album:${String(group[0].caption)}`);
        throw mediaError;
      });

    await expect(
      provider.post(
        'channel',
        '-1001',
        details('x'.repeat(1025), mediaItems(11))
      )
    ).rejects.toBe(mediaError);
    expect(calls).toEqual(['album:undefined', 'album:undefined']);
    expect(bot.sendMessage).not.toHaveBeenCalled();
  });

  it('replies with the first media group but not later groups or split text', async () => {
    const { bot } = makeBot();
    const provider = new TelegramProvider(bot as any);
    const longText = 'x'.repeat(1025);

    await provider.comment(
      'channel',
      '99',
      undefined,
      '-1001',
      details(longText, mediaItems(11)),
      {} as any
    );

    expect(bot.sendMediaGroup).toHaveBeenCalledTimes(2);
    expect(bot.sendMediaGroup.mock.calls[0][2]).toEqual({
      reply_to_message_id: 99,
    });
    expect(bot.sendMediaGroup.mock.calls[1][2]).toEqual({});
    expect(bot.sendMessage.mock.calls[0][2]).toEqual({
      parse_mode: 'HTML',
    });
  });

  it('does not send the separate text when media delivery fails', async () => {
    const { bot } = makeBot();
    const mediaError = new Error('media failed');
    bot.sendPhoto.mockRejectedValueOnce(mediaError);
    const provider = new TelegramProvider(bot as any);

    await expect(
      provider.post('channel', '-1001', details('x'.repeat(1025)))
    ).rejects.toBe(mediaError);
    expect(bot.sendMessage).not.toHaveBeenCalled();
  });

  it('propagates a failure from the separate text message', async () => {
    const { bot } = makeBot();
    const textError = new Error('text failed');
    bot.sendMessage.mockRejectedValueOnce(textError);
    const provider = new TelegramProvider(bot as any);

    await expect(
      provider.post('channel', '-1001', details('x'.repeat(1025)))
    ).rejects.toBe(textError);
  });
});

describe('Telegram connection discovery', () => {
  const providerFor = (bot: any, store = new MemoryKeyValueStore()) =>
    new TelegramProvider(
      bot,
      new TelegramUpdatesHub(bot, new MemoryKeyValueStore()),
      store
    );

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['/start nonce_123', { kind: 'start', nonce: 'nonce_123' }],
    ['/start@vezdepost_bot nonce-123', { kind: 'start', nonce: 'nonce-123' }],
    ['/connect nonce_123', { kind: 'connect', nonce: 'nonce_123' }],
  ])('parses %s', (text, expected) => {
    expect(parseTelegramConnectionMessage(text)).toEqual(expected);
  });

  it.each([
    '/start',
    '/connect',
    '/connect nonce extra',
    'x/connect nonce',
    '/start nonce.with.dot',
  ])('rejects %s', (text) => {
    expect(parseTelegramConnectionMessage(text)).toBeNull();
  });

  it('requires a group administrator role', () => {
    expect(
      evaluateTelegramPermissions('supergroup', { status: 'member' } as any)
    ).toBe('bot_not_admin');
    expect(
      evaluateTelegramPermissions('group', {
        status: 'administrator',
      } as any)
    ).toBe('ready');
  });

  it('accepts a creator for both destination types', () => {
    expect(
      evaluateTelegramPermissions('group', { status: 'creator' } as any)
    ).toBe('ready');
    expect(
      evaluateTelegramPermissions('channel', { status: 'creator' } as any)
    ).toBe('ready');
  });

  it('requires the channel posting permission', () => {
    expect(
      evaluateTelegramPermissions('channel', {
        status: 'administrator',
        can_post_messages: false,
      } as any)
    ).toBe('missing_post_permission');
    expect(
      evaluateTelegramPermissions('channel', {
        status: 'administrator',
        can_post_messages: true,
      } as any)
    ).toBe('ready');
  });

  const makeConnectionBot = ({
    updates = [],
    chatType = 'supergroup',
    member = { status: 'administrator' },
  }: {
    updates?: any[];
    chatType?: string;
    member?: Record<string, unknown>;
  } = {}) => ({
    getUpdates: vi.fn().mockResolvedValue(updates),
    getMe: vi.fn().mockResolvedValue({ id: 42 }),
    getChat: vi.fn().mockResolvedValue({ id: -1001, type: chatType }),
    getChatMember: vi.fn().mockResolvedValue(member),
    deleteMessage: vi.fn().mockResolvedValue(true),
    sendMessage: vi.fn().mockResolvedValue({ message_id: 2 }),
  });

  it('waits without leaking update offsets to the client', async () => {
    const bot = makeConnectionBot({ updates: [{ update_id: 77 }] });

    await expect(
      providerFor(bot).getBotId({ word: 'nonce_123' })
    ).resolves.toEqual({ status: 'waiting' });
    expect(bot.getUpdates).toHaveBeenCalledWith({
      timeout: 0,
      allowed_updates: ['message', 'channel_post', 'business_connection'],
    });
  });

  it('ignores a client offset and still finds the command', async () => {
    const bot = makeConnectionBot({
      updates: [
        {
          update_id: 77,
          message: {
            text: '/connect nonce_123',
            chat: { id: -1001, type: 'supergroup' },
          },
        },
      ],
    });

    await expect(
      providerFor(bot).getBotId({ word: 'nonce_123', id: 5000 })
    ).resolves.toEqual({ status: 'ready', chatId: -1001 });
  });

  it('discovers a group from its automatic start payload', async () => {
    const bot = makeConnectionBot({
      updates: [
        {
          update_id: 77,
          message: {
            message_id: 4,
            text: '/start@vezdepost_bot nonce_123',
            chat: { id: -1001, type: 'supergroup' },
          },
        },
      ],
    });
    const provider = providerFor(bot);

    await expect(provider.getBotId({ word: 'nonce_123' })).resolves.toEqual({
      status: 'ready',
      chatId: -1001,
    });
  });

  it('keeps the legacy connect command for channel discovery', async () => {
    const bot = makeConnectionBot({
      chatType: 'channel',
      member: { status: 'administrator', can_post_messages: true },
      updates: [
        {
          update_id: 77,
          channel_post: {
            message_id: 4,
            text: '/connect nonce_123',
            chat: { id: -1001, type: 'channel' },
          },
        },
      ],
    });
    const provider = providerFor(bot);

    await expect(provider.getBotId({ word: 'nonce_123' })).resolves.toEqual({
      status: 'ready',
      chatId: -1001,
    });
  });

  it('does not accept a near nonce match', async () => {
    const bot = makeConnectionBot({
      updates: [
        {
          update_id: 77,
          message: {
            text: '/connect nonce_1234',
            chat: { id: -1001, type: 'supergroup' },
          },
        },
      ],
    });
    const provider = providerFor(bot);

    await expect(provider.getBotId({ word: 'nonce_123' })).resolves.toEqual({
      status: 'waiting',
    });
    expect(bot.getChatMember).not.toHaveBeenCalled();
  });

  it('returns a candidate chat when the bot is not an administrator', async () => {
    const bot = makeConnectionBot({
      member: { status: 'member' },
      updates: [
        {
          update_id: 77,
          message: {
            text: '/connect nonce_123',
            chat: { id: -1001, type: 'supergroup' },
          },
        },
      ],
    });
    const provider = providerFor(bot);

    await expect(provider.getBotId({ word: 'nonce_123' })).resolves.toEqual({
      status: 'bot_not_admin',
      candidateChatId: -1001,
    });
  });

  const connectUpdate = (nonce: string, chatId: number) => ({
    update_id: 77,
    message: {
      text: `/connect ${nonce}`,
      chat: { id: chatId, type: 'supergroup' },
    },
  });

  it('rechecks a candidate chat without fetching updates again', async () => {
    const bot = makeConnectionBot({
      member: { status: 'member' },
      updates: [connectUpdate('nonce_123', -1001)],
    });
    const provider = providerFor(bot);
    await provider.getBotId({ word: 'nonce_123' });
    bot.getChatMember.mockResolvedValue({ status: 'administrator' });
    bot.getUpdates.mockClear();

    await expect(
      provider.getBotId({ word: 'nonce_123', chatId: -1001 })
    ).resolves.toEqual({ status: 'ready', chatId: -1001 });
    expect(bot.getUpdates).not.toHaveBeenCalled();
  });

  it('does not recheck a chat that never posted the nonce', async () => {
    const bot = makeConnectionBot();
    const provider = providerFor(bot);

    await expect(
      provider.getBotId({ word: 'nonce_123', chatId: -1001 })
    ).resolves.toEqual({ status: 'waiting' });
    expect(bot.getChatMember).not.toHaveBeenCalled();
  });

  it('authenticates only the chat that posted the nonce, once', async () => {
    const bot = makeConnectionBot({
      updates: [connectUpdate('nonce_123', -1001)],
    });
    const provider = providerFor(bot);
    const { state, codeVerifier } = await provider.generateAuthUrl();
    expect(codeVerifier).toBe(state);
    await provider.getBotId({ word: 'nonce_123' });

    await expect(
      provider.authenticate({
        code: '@someone_else',
        codeVerifier: 'nonce_123',
      })
    ).resolves.toBe('Telegram connection expired. Start again.');
    await expect(
      provider.authenticate({ code: '-1001', codeVerifier: 'nonce_123' })
    ).resolves.toBe('Telegram connection expired. Start again.');
  });

  it('authenticates the verified chat', async () => {
    const bot = makeConnectionBot({
      updates: [connectUpdate('nonce_123', -1001)],
    });
    const provider = providerFor(bot);
    await provider.getBotId({ word: 'nonce_123' });

    await expect(
      provider.authenticate({ code: '-1001', codeVerifier: 'nonce_123' })
    ).resolves.toMatchObject({ accessToken: '-1001' });
    await expect(
      provider.authenticate({ code: '-1001', codeVerifier: 'nonce_123' })
    ).resolves.toBe('Telegram connection expired. Start again.');
  });

  it('rejects a chat id that was not verified for the nonce', async () => {
    const bot = makeConnectionBot();
    const provider = providerFor(bot);

    await expect(
      provider.authenticate({
        code: '@victim_channel',
        codeVerifier: 'nonce_123',
      })
    ).resolves.toBe('Telegram connection expired. Start again.');
    expect(bot.getChat).not.toHaveBeenCalled();
  });

  it('returns a recoverable status when Telegram fails', async () => {
    const bot = makeConnectionBot();
    bot.getUpdates.mockRejectedValueOnce(new Error('Telegram unavailable'));
    const provider = providerFor(bot);

    await expect(provider.getBotId({ word: 'nonce_123' })).resolves.toEqual({
      status: 'telegram_error',
    });
  });
});

describe('Telegram analytics', () => {
  const widgetHtml = `
<div class="tgme_widget_message_reactions js-message_reactions"><span class="tgme_reaction tgme_reaction_paid"><i class="icon icon-telegram-stars"></i>6.56K</span><span class="tgme_reaction"><tg-emoji emoji-id="1"></tg-emoji>1.5K</span><span class="tgme_reaction"><i class="emoji"><b>👍</b></i>43</span></div>
<div class="tgme_widget_message_info js-message_info">
  <span class="tgme_widget_message_views">1.2K</span><span class="copyonly"> views</span>
</div>`;

  const makeAnalyticsBot = () => ({
    getChat: vi.fn(
      async (): Promise<any> => ({ id: -1001, username: 'vezdepost' })
    ),
    getChatMemberCount: vi.fn(async () => 1234),
  });
  const providerFor = (bot: any) => new TelegramProvider(bot, {} as any);
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({
      ok: true,
      text: async () => widgetHtml,
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  it.each([
    ['987', 987],
    ['1.2K', 1200],
    ['4.45M', 4450000],
    ['3M', 3000000],
    ['2k', 2000],
    ['1,234', 1234],
    ['', null],
    ['views', null],
  ])('parses the widget counter %s', (value, expected) => {
    expect(parseTelegramCount(value)).toBe(expected);
  });

  it('parses views and sums free reactions from the widget', () => {
    expect(parseTelegramPostWidget(widgetHtml)).toEqual({
      views: 1200,
      reactions: 1543,
    });
  });

  it('returns nulls for a widget without counters', () => {
    expect(
      parseTelegramPostWidget(
        '<div class="tgme_widget_message_error">Post not found</div>'
      )
    ).toEqual({ views: null, reactions: null });
  });

  it('returns views and reactions for a public channel post', async () => {
    const result = await providerFor(makeAnalyticsBot()).postAnalytics(
      'vezdepost',
      '-1001',
      '42',
      7
    );

    expect(fetchMock).toHaveBeenCalledWith(
      'https://t.me/vezdepost/42?embed=1',
      expect.objectContaining({ signal: expect.anything() })
    );
    expect(result.map(({ label, data }) => [label, data[0].total])).toEqual([
      ['Views', '1200'],
      ['Reactions', '1543'],
    ]);
    expect(result[0].percentageChange).toBe(0);
  });

  it('uses the current username when the channel was renamed', async () => {
    const bot = makeAnalyticsBot();
    bot.getChat.mockResolvedValueOnce({ id: -1001, username: 'renamed' });

    await providerFor(bot).postAnalytics('vezdepost', '-1001', '42', 7);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://t.me/renamed/42?embed=1',
      expect.anything()
    );
  });

  it('returns no post statistics for a private channel', async () => {
    const bot = makeAnalyticsBot();
    bot.getChat.mockResolvedValueOnce({ id: -1001 });

    await expect(
      providerFor(bot).postAnalytics('-1001', '-1001', '42', 7)
    ).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to the stored username when getChat fails', async () => {
    const bot = makeAnalyticsBot();
    bot.getChat.mockRejectedValueOnce(new Error('Telegram unavailable'));

    await providerFor(bot).postAnalytics('vezdepost', '-1001', '42', 7);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://t.me/vezdepost/42?embed=1',
      expect.anything()
    );
  });

  it('skips a private channel when getChat fails', async () => {
    const bot = makeAnalyticsBot();
    bot.getChat.mockRejectedValueOnce(new Error('Telegram unavailable'));

    await expect(
      providerFor(bot).postAnalytics('-1001', '-1001', '42', 7)
    ).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns no post statistics when the widget request fails', async () => {
    fetchMock.mockRejectedValueOnce(new Error('timeout'));

    await expect(
      providerFor(makeAnalyticsBot()).postAnalytics(
        'vezdepost',
        '-1001',
        '42',
        7
      )
    ).resolves.toEqual([]);
  });

  it('returns no post statistics for a non-200 widget response', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, text: async () => '' });

    await expect(
      providerFor(makeAnalyticsBot()).postAnalytics(
        'vezdepost',
        '-1001',
        '42',
        7
      )
    ).resolves.toEqual([]);
  });

  it('ignores a non-numeric release id', async () => {
    const bot = makeAnalyticsBot();

    await expect(
      providerFor(bot).postAnalytics('vezdepost', '-1001', 'missing', 7)
    ).resolves.toEqual([]);
    expect(bot.getChat).not.toHaveBeenCalled();
  });

  it('reports channel subscribers as a single data point', async () => {
    const bot = makeAnalyticsBot();

    const result = await providerFor(bot).analytics('vezdepost', '-1001', 7);

    expect(bot.getChatMemberCount).toHaveBeenCalledWith('-1001');
    expect(result).toHaveLength(1);
    expect(result[0].label).toBe('Subscribers');
    expect(result[0].data).toEqual([
      { total: '1234', date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
    ]);
  });

  it('throws when Telegram fails so the empty result is not cached', async () => {
    const bot = makeAnalyticsBot();
    bot.getChatMemberCount.mockRejectedValueOnce(new Error('Forbidden'));

    await expect(
      providerFor(bot).analytics('vezdepost', '-1001', 7)
    ).rejects.toThrow('Forbidden');
  });
});
