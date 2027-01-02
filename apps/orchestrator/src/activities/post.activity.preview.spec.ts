import { beforeEach, describe, expect, it, vi } from 'vitest';

const callTelegramApi = vi.hoisted(() => vi.fn());
vi.mock(
  '@gitroom/nestjs-libraries/integrations/social/telegram.rich.api',
  async (importOriginal) => ({
    ...(await importOriginal<any>()),
    callTelegramApi,
  })
);
vi.mock('@gitroom/helpers/utils/media.source', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  authorizeMediaSource: vi.fn(async () => undefined),
}));

import { PostActivity } from './post.activity';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { MaxProvider } from '@gitroom/nestjs-libraries/integrations/social/max.provider';
import { TelegramProvider } from '@gitroom/nestjs-libraries/integrations/social/telegram.provider';
import { VkProvider } from '@gitroom/nestjs-libraries/integrations/social/vk.provider';
import { VkGroupProvider } from '@gitroom/nestjs-libraries/integrations/social/vk.group.provider';
import { quickPostContent } from '@gitroom/nestjs-libraries/quick-post/quick.post.service';
import { quickPostPreview } from '@gitroom/frontend/components/mobile/quick.post.preview';

const IMAGE = 'https://media.test/photo.jpg';
const VIDEO = 'https://media.test/clip.mp4';

// What the phone editor holds: paragraphs, bold, italic, a link (with the
// attributes TipTap adds), a line break and both kinds of lists.
const POST =
  '<p>Первый <strong>жирный Bold 1</strong> и <em>курсив</em> &amp; &lt;b&gt;</p>' +
  '<p>Второй <a target="_blank" rel="noopener noreferrer nofollow" href="https://vezdepost.ru/?a=1&amp;b=2">сайт</a><br>та же мысль</p>' +
  '<ul><li><p>раз</p></li><li><p>два</p></li></ul>' +
  '<ol><li><p>три</p></li><li><p>четыре</p></li></ol>' +
  '<p>Конец</p>';

/** Publishes stored content through the real activity and provider. */
const publish = async (
  identifier: string,
  content: string,
  paths: string[] = []
): Promise<string> => {
  const sent: string[] = [];
  const media = paths.map((path) => ({
    id: path,
    path,
    type: path.endsWith('.mp4') ? 'video' : 'image',
  }));
  const bot = {
    sendMessage: vi.fn(async (_chat: string, text: string) => {
      sent.push(text);
      return { message_id: 1 };
    }),
    sendVideo: vi.fn(async (_chat: string, _file: unknown, options: any) => {
      if (options.caption) {
        sent.push(options.caption);
      }
      return { message_id: 1 };
    }),
  };
  callTelegramApi.mockImplementation(async (_token, _method, fields) => {
    sent.push(JSON.parse(fields.rich_message).html);
    return { message_id: 1 };
  });
  const maxApi = {
    raw: {
      post: vi.fn(async (_method: string, { body }: any) => {
        sent.push(body.text);
        return { message: { body: { mid: 'mid.1' } } };
      }),
    },
  };
  const vk = new VkProvider();
  vi.spyOn(vk, 'fetch').mockImplementation((async (_url: string, init: any) => {
    sent.push(init.body.get('message'));
    return { json: async () => ({ response: { post_id: 1 } }) };
  }) as any);
  const provider = {
    telegram: () => new TelegramProvider(bot as any),
    max: () => new MaxProvider(maxApi as any),
    vk: () => vk,
  }[identifier]!();

  const manager = new IntegrationManager();
  vi.spyOn(manager, 'getSocialIntegration').mockReturnValue(provider as any);
  const activity = new PostActivity(
    {
      updateTags: vi.fn(async () => [
        { id: 'post-1', content, settings: '{}', image: JSON.stringify(media) },
      ]),
      updateMedia: vi.fn(async () => media),
    } as any,
    {} as any,
    manager,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );
  await activity.postSocial(
    {
      id: 'integration-1',
      internalId: 'channel',
      token: '321',
      providerIdentifier: identifier,
      organizationId: 'org-1',
    } as any,
    [{ id: 'post-1' } as any]
  );
  expect(sent).toHaveLength(1);
  return sent[0];
};

const preview = (identifier: string, html: string, paths: string[] = []) =>
  quickPostPreview(
    { id: identifier, name: identifier, identifier },
    { html, media: paths.map((path) => ({ id: path, path })) }
  );

beforeEach(() => {
  vi.stubEnv('BILLING_PROVIDER', '');
  vi.stubEnv('STRIPE_PUBLISHABLE_KEY', '');
  vi.stubEnv('STRIPE_SECRET_KEY', '');
  vi.stubEnv('TELEGRAM_TOKEN', 'test-token');
  callTelegramApi.mockReset();
});

describe('phone preview against the published text', () => {
  const long = `<p>${'Длинный текст. '.repeat(100)}</p><p>Конец</p>`;

  it.each([
    ['telegram', POST, []],
    ['telegram', POST, [VIDEO]],
    ['telegram', long, [VIDEO]],
    ['max', POST, []],
    ['vk', POST, []],
    [
      'vk',
      '<p><strong>Скидка Sale 50% 🎉 #Sale @durov <a href="https://e.com/Ab1">Site 1</a> vk.com/a1</strong></p>',
      [],
    ],
    ['telegram', '<p>Один</p><p></p><p>Два</p>', []],
    ['max', '<p>Один</p><p></p><p>Два</p>', []],
    ['vk', '<p>Один</p><p></p><p>Два</p>', []],
  ] as Array<[string, string, string[]]>)(
    'shows for %s exactly what the provider sends (%#)',
    async (identifier, html, paths) => {
      const published = await publish(
        identifier,
        quickPostContent({ text: '', html }),
        paths
      );
      expect(preview(identifier, html, paths).value).toBe(published);
    }
  );

  it('shows the Telegram photo post as sent, the photo reference aside', async () => {
    const published = await publish(
      'telegram',
      quickPostContent({ text: '', html: POST }),
      [IMAGE]
    );
    expect(
      preview('telegram', POST, [IMAGE]).value.replace(
        IMAGE,
        'tg://photo?id=p0'
      )
    ).toBe(published);
  });

  it('gives a VK group the same text as a VK page', () => {
    expect(new VkGroupProvider().identifier).toBe('vk-group');
    expect(preview('vk-group', POST).value).toBe(preview('vk', POST).value);
  });

  it('is the expected text for the subscriber', () => {
    expect(preview('telegram', POST).value).toBe(
      '<p>Первый <b>жирный Bold 1</b> и <i>курсив</i> &amp; &lt;b&gt;</p>\n\n' +
        '<p>Второй <a href="https://vezdepost.ru/?a=1&amp;b=2">сайт</a><br/>та же мысль</p>\n\n' +
        '<ul><li><p>раз</p>\n\n</li><li>\n\n<p>два</p>\n\n</li></ul>\n\n' +
        '<ol><li><p>три</p>\n\n</li><li>\n\n<p>четыре</p>\n\n</li></ol>\n\n' +
        '<p>Конец</p>'
    );
    expect(preview('max', POST).value).toBe(
      'Первый <b>жирный Bold 1</b> и <i>курсив</i> &amp; &lt;b&gt;\n\n' +
        'Второй <a href="https://vezdepost.ru/?a=1&amp;b=2">сайт</a>\nта же мысль\n\n' +
        '- раз\n- два\n\n- три\n- четыре\n\nКонец'
    );
    expect(preview('vk', POST).value).toBe(
      'Первый жирный 𝗕𝗼𝗹𝗱 𝟭 и курсив & <b>\n\n' +
        'Второй сайт — https://vezdepost.ru/?a=1&b=2\nта же мысль\n\n' +
        '- раз\n- два\n\n- три\n- четыре\n\nКонец'
    );
  });
});

describe('MAX paragraphs', () => {
  it.each([
    ['desktop editor', '<p>Один</p><p>Два</p>'],
    ['desktop editor, blank line typed', '<p>Один</p><p></p><p>Два</p>'],
    [
      'phone editor',
      quickPostContent({ text: '', html: '<p>Один</p><p>Два</p>' }),
    ],
    ['assistant text', quickPostContent({ text: 'Один\nДва' })],
    ['assistant text, blank line', quickPostContent({ text: 'Один\n\nДва' })],
  ])('go out with one blank line between them: %s', async (_from, content) => {
    expect(await publish('max', content)).toBe('Один\n\nДва');
  });
});
