import { describe, expect, it, vi } from 'vitest';
import {
  QuickPostError,
  QuickPostService,
  validationMessage,
} from './quick.post.service';
import { sanitizePostContent } from '@gitroom/helpers/utils/sanitize.post.content';

const integrations = [
  {
    id: 'vk-1',
    name: 'My VK',
    providerIdentifier: 'vk',
    disabled: false,
    refreshNeeded: false,
    inBetweenSteps: false,
  },
  {
    id: 'tg-1',
    name: 'Channel',
    providerIdentifier: 'telegram',
    disabled: false,
    refreshNeeded: false,
    inBetweenSteps: false,
  },
  {
    id: 'pin-1',
    name: 'Boards',
    providerIdentifier: 'pinterest',
    disabled: false,
    refreshNeeded: false,
    inBetweenSteps: false,
  },
  {
    id: 'off-1',
    name: 'Off',
    providerIdentifier: 'x',
    disabled: true,
    refreshNeeded: false,
    inBetweenSteps: false,
  },
  {
    id: 'old-1',
    name: 'Expired',
    providerIdentifier: 'x',
    disabled: false,
    refreshNeeded: true,
    inBetweenSteps: false,
  },
];

const validResult = (name: string) => ({
  identifier: 'x',
  name,
  emptyContent: false,
  valid: true,
  errors: true as const,
  tooLong: false,
  maximumCharacters: 1000,
});

const media = [{ id: 'media-1', path: 'https://app.test/uploads/a.jpg' }];

const make = () => {
  const deps = {
    integrationService: {
      getIntegrationsList: vi.fn(async () => integrations),
      findFreeDateTime: vi.fn(async () => [120, 400]),
    },
    postsService: {
      validatePosts: vi.fn(async (_org: string, posts: any[]) =>
        posts.map((post) =>
          post.integration.id === 'pin-1'
            ? {
                ...validResult('Boards'),
                valid: false,
                settingsError: 'Board is required',
              }
            : validResult(post.integration.id)
        )
      ),
      mapTypeToPost: vi.fn(async (body: any) => body),
      createPost: vi.fn(async () => [{ postId: 'p1' }]),
      findFreeDateTime: vi.fn(async () => '2026-10-13T02:00:00'),
    },
    now: () => new Date('2026-10-12T10:00:00.000Z'),
  };
  return { service: new QuickPostService(deps as any), deps };
};

describe('QuickPostService', () => {
  it('offers only active channels', async () => {
    const { service } = make();

    await expect(service.listChannels('org-1')).resolves.toEqual([
      { id: 'vk-1', name: 'My VK', providerIdentifier: 'vk' },
      { id: 'tg-1', name: 'Channel', providerIdentifier: 'telegram' },
      { id: 'pin-1', name: 'Boards', providerIdentifier: 'pinterest' },
    ]);
  });

  it('creates a "now" post per valid channel and reports the rest', async () => {
    const { service, deps } = make();

    const result = await service.publish(
      'org-1',
      {
        text: 'Hello\nworld',
        media,
        integrationIds: ['vk-1', 'tg-1', 'pin-1'],
        schedule: { type: 'now' },
      },
      'API'
    );

    expect(deps.postsService.createPost).toHaveBeenCalledTimes(2);
    const body = deps.postsService.mapTypeToPost.mock.calls[0][0];
    expect(body.type).toBe('now');
    expect(body.date).toBe('2026-10-12T10:00:00.000Z');
    expect(body.posts[0].settings).toEqual({ __type: 'vk' });
    expect(body.posts[0].value[0]).toMatchObject({
      content: '<p>Hello</p><p>world</p>',
      image: media,
    });
    expect(deps.postsService.createPost.mock.calls[0]).toEqual([
      'org-1',
      expect.anything(),
      'API',
    ]);
    expect(result).toEqual({
      published: [
        { id: 'vk-1', name: 'My VK' },
        { id: 'tg-1', name: 'Channel' },
      ],
      failed: [{ id: 'pin-1', name: 'Boards', error: 'Board is required' }],
    });
  });

  describe('formatted html', () => {
    const publishHtml = async (html: string, extra: object = {}) => {
      const { service, deps } = make();
      await service.publish(
        'org-1',
        {
          text: 'Plain fallback',
          html,
          media: [],
          integrationIds: ['vk-1'],
          schedule: { type: 'now' },
          ...extra,
        },
        'WEB'
      );
      return deps.postsService.mapTypeToPost.mock.calls[0][0].posts[0]
        .value[0].content as string;
    };

    it('uses the editor html instead of the plain text', async () => {
      const html =
        '<p><strong>Bold</strong> and <em>italic</em> <a href="https://vezdepost.ru" target="_blank" rel="noopener noreferrer nofollow">link</a></p><ul><li><p>one</p></li></ul><ol><li><p>two</p></li></ol>';
      // Same stored markup as the desktop post for this input: formatting
      // kept, the link's target/rel dropped.
      expect(await publishHtml(html)).toBe(sanitizePostContent(html));
      expect(await publishHtml(html)).toBe(
        '<p><strong>Bold</strong> and <em>italic</em> <a href="https://vezdepost.ru">link</a></p><ul><li><p>one</p></li></ul><ol><li><p>two</p></li></ol>'
      );
    });

    it('drops a remote image (tracking pixel) and keeps the text', async () => {
      expect(
        await publishHtml('<p>x</p><img src="https://evil.test/p.gif">')
      ).toBe('<p>x</p>');
    });

    it('refuses deeply nested html with a user error instead of crashing', async () => {
      const { service, deps } = make();
      const deep = '<span>'.repeat(5000) + 'x' + '</span>'.repeat(5000);
      await expect(
        service.publish(
          'org-1',
          {
            text: 'x',
            html: deep,
            media: [],
            integrationIds: ['vk-1'],
            schedule: { type: 'now' },
          },
          'WEB'
        )
      ).rejects.toThrow(new QuickPostError('Слишком сложное оформление текста'));
      expect(deps.postsService.createPost).not.toHaveBeenCalled();
    });

    it('sanitizes it with the mobile allowlist', async () => {
      const content = await publishHtml(
        '<p onclick="steal()">Hi<script>alert(1)</script> <a href="javascript:alert(1)">x</a></p><iframe src="https://evil.test"></iframe>'
      );
      expect(content).toBe('<p>Hi <a>x</a></p>');
    });

    it('refuses html with no visible text and no media', async () => {
      const { service } = make();
      await expect(
        service.publish(
          'org-1',
          {
            text: '',
            html: '<p></p><p><script>x</script></p>',
            media: [],
            integrationIds: ['vk-1'],
            schedule: { type: 'now' },
          },
          'WEB'
        )
      ).rejects.toThrow(new QuickPostError('Пустой пост'));
    });

    it('publishes the plain text when html is null or empty', async () => {
      for (const html of [null, '']) {
        const { service, deps } = make();
        const result = await service.publish(
          'org-1',
          {
            text: 'a <b>x</b>',
            html,
            media: [],
            integrationIds: ['vk-1'],
            schedule: { type: 'now' },
          },
          'WEB'
        );
        expect(result.failed).toEqual([]);
        expect(
          deps.postsService.mapTypeToPost.mock.calls[0][0].posts[0].value[0]
            .content
        ).toBe('<p>a &lt;b&gt;x&lt;/b&gt;</p>');
      }
    });

    describe('every html × text × media combination', () => {
      const media = [{ id: 'm1', path: 'https://app.test/uploads/a.jpg' }];
      const blankHtml: Array<[string, string | null | undefined]> = [
        ['absent', undefined],
        ['null', null],
        ['empty', ''],
        ['spaces', '   '],
        ['empty paragraph', '<p></p>'],
        ['paragraph with a break', '<p><br></p>'],
        ['nbsp only', '<p>&nbsp;</p>'],
        ['only stripped tags', '<img src="https://evil.test/p.gif"><iframe></iframe>'],
        ['empty link', '<p><a href="https://vezdepost.ru"></a></p>'],
        ['invisible format characters', '<p>\u200B\u2060\u200D\uFEFF</p><p>\u00A0\u200B</p>'],
      ];
      const run = async (
        html: string | null | undefined,
        text: string,
        withMedia: boolean
      ) => {
        const { service, deps } = make();
        await service.publish(
          'org-1',
          {
            text,
            ...(html === undefined ? {} : { html }),
            media: withMedia ? media : [],
            integrationIds: ['vk-1'],
            schedule: { type: 'now' },
          },
          'WEB'
        );
        const value =
          deps.postsService.mapTypeToPost.mock.calls[0][0].posts[0].value[0];
        return { content: value.content, images: value.image.length };
      };

      for (const [name, html] of blankHtml) {
        for (const withMedia of [false, true]) {
          it(`html ${name}, text set, media ${withMedia}: publishes the text`, async () => {
            expect(await run(html, 'Plain <b>x</b>', withMedia)).toEqual({
              content: '<p>Plain &lt;b&gt;x&lt;/b&gt;</p>',
              images: withMedia ? 1 : 0,
            });
          });
        }
        it(`html ${name}, text empty, media: publishes the media alone as before`, async () => {
          expect(await run(html, '  ', true)).toEqual({ content: '', images: 1 });
        });
        it(`html ${name}, text empty, no media: empty post`, async () => {
          await expect(run(html, '  ', false)).rejects.toThrow(
            new QuickPostError('Пустой пост')
          );
        });
      }

      it('keeps an emoji family (ZWJ inside) as visible text, byte for byte', async () => {
        const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
        for (const html of [`<p>${family}</p>`, `<p><strong>${family}</strong> семья</p>`]) {
          expect(await run(html, 'Plain', false)).toEqual({
            content: html,
            images: 0,
          });
        }
      });

      for (const [text, withMedia] of [
        ['Plain', false],
        ['Plain', true],
        ['', false],
        ['', true],
      ] as const) {
        it(`formatted html wins (text "${text}", media ${withMedia})`, async () => {
          expect(
            await run('<p><strong>Hi</strong><img src="https://e.test/p.gif"></p>', text, withMedia)
          ).toEqual({
            content: '<p><strong>Hi</strong></p>',
            images: withMedia ? 1 : 0,
          });
        });
      }
    });

    it('keeps the plain-text conversion when html is absent', async () => {
      const { service, deps } = make();
      await service.publish(
        'org-1',
        {
          text: 'a <b>not bold</b>\n\nb & c',
          media: [],
          integrationIds: ['vk-1'],
          schedule: { type: 'now' },
        },
        'WEB'
      );
      expect(
        deps.postsService.mapTypeToPost.mock.calls[0][0].posts[0].value[0]
          .content
      ).toBe('<p>a &lt;b&gt;not bold&lt;/b&gt;</p><p>b &amp; c</p>');
    });
  });

  it('without html, content is byte-for-byte the pre-html conversion', async () => {
    // Verbatim copy of the conversion publish() used before the html field.
    const before = (text: string) =>
      text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map(
          (line) =>
            `<p>${line
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')}</p>`
        )
        .join('');
    const texts = [
      'Hi',
      'a <b>not bold</b>\n\nb & c',
      '  padded  \n\n\n<script>alert(1)</script>\n"quotes" \'single\' &amp;',
      'Эмодзи 🎉\r\nвторая строка\t\n<img src="https://evil.test/p.gif">',
      '<span>'.repeat(5000),
    ];
    for (const text of texts) {
      const { service, deps } = make();
      await service.publish(
        'org-1',
        { text, media: [], integrationIds: ['vk-1'], schedule: { type: 'now' } },
        'WEB'
      );
      expect(
        deps.postsService.mapTypeToPost.mock.calls[0][0].posts[0].value[0]
          .content
      ).toBe(before(text));
    }
  });

  it('uses one organization-wide free slot for every channel in queue', async () => {
    const { service, deps } = make();

    await service.publish(
      'org-1',
      {
        text: 'Hi',
        media: [],
        integrationIds: ['vk-1', 'tg-1'],
        schedule: { type: 'queue' },
      },
      'WEB'
    );

    expect(deps.postsService.findFreeDateTime).toHaveBeenCalledTimes(1);
    expect(deps.postsService.findFreeDateTime).toHaveBeenCalledWith('org-1');
    const dates = deps.postsService.mapTypeToPost.mock.calls.map(
      (call) => call[0]
    );
    expect(dates).toHaveLength(2);
    for (const body of dates) {
      expect(body).toMatchObject({
        type: 'schedule',
        date: '2026-10-13T02:00:00',
      });
    }
  });

  it('refuses queue when no channel has posting times', async () => {
    const { service, deps } = make();
    deps.integrationService.findFreeDateTime.mockResolvedValueOnce([]);

    await expect(
      service.publish(
        'org-1',
        {
          text: 'Hi',
          media: [],
          integrationIds: ['vk-1'],
          schedule: { type: 'queue' },
        },
        'WEB'
      )
    ).rejects.toThrow(
      new QuickPostError('У каналов нет расписания — задайте время публикации')
    );
    expect(deps.postsService.findFreeDateTime).not.toHaveBeenCalled();
    expect(deps.postsService.createPost).not.toHaveBeenCalled();
  });

  it('schedules at the given date', async () => {
    const { service, deps } = make();

    await service.publish(
      'org-1',
      {
        text: 'Hi',
        media: [],
        integrationIds: ['vk-1'],
        schedule: { type: 'date', date: '2026-10-20T08:00:00.000Z' },
      },
      'WEB'
    );

    expect(deps.postsService.mapTypeToPost.mock.calls[0][0]).toMatchObject({
      type: 'schedule',
      date: '2026-10-20T08:00:00.000Z',
    });
  });

  it('refuses a date in the past', async () => {
    const { service, deps } = make();

    await expect(
      service.publish(
        'org-1',
        {
          text: 'Hi',
          media: [],
          integrationIds: ['vk-1'],
          schedule: { type: 'date', date: '2026-10-01T08:00:00.000Z' },
        },
        'WEB'
      )
    ).rejects.toThrow(new QuickPostError('Дата публикации уже прошла'));
    expect(deps.postsService.createPost).not.toHaveBeenCalled();
  });

  it('deduplicates integration ids', async () => {
    const { service, deps } = make();

    const result = await service.publish(
      'org-1',
      {
        text: 'Hi',
        media: [],
        integrationIds: ['vk-1', 'vk-1'],
        schedule: { type: 'now' },
      },
      'WEB'
    );

    expect(deps.postsService.createPost).toHaveBeenCalledTimes(1);
    expect(result.published).toEqual([{ id: 'vk-1', name: 'My VK' }]);
  });

  it('ignores integrations outside the organization or no longer active', async () => {
    const { service, deps } = make();

    const result = await service.publish(
      'org-1',
      {
        text: 'Hi',
        media: [],
        integrationIds: ['off-1', 'old-1', 'other-org', 'vk-1'],
        schedule: { type: 'now' },
      },
      'WEB'
    );

    expect(result.published).toEqual([{ id: 'vk-1', name: 'My VK' }]);
    expect(deps.postsService.createPost).toHaveBeenCalledTimes(1);
  });

  it('reports a channel whose post creation throws', async () => {
    const { service, deps } = make();
    deps.postsService.createPost.mockRejectedValueOnce(new Error('Boom'));

    const result = await service.publish(
      'org-1',
      {
        text: 'Hi',
        media: [],
        integrationIds: ['vk-1', 'tg-1'],
        schedule: { type: 'now' },
      },
      'WEB'
    );

    expect(result).toEqual({
      published: [{ id: 'tg-1', name: 'Channel' }],
      failed: [{ id: 'vk-1', name: 'My VK', error: 'Boom' }],
    });
  });

  it('shows the details of a Nest validation error', async () => {
    const { service, deps } = make();
    deps.postsService.mapTypeToPost.mockRejectedValueOnce(
      Object.assign(new Error('Bad Request Exception'), {
        getResponse: () => ({ message: ['date must be a valid date'] }),
      })
    );

    const result = await service.publish(
      'org-1',
      {
        text: 'Hi',
        media: [],
        integrationIds: ['vk-1'],
        schedule: { type: 'now' },
      },
      'WEB'
    );

    expect(result.failed).toEqual([
      { id: 'vk-1', name: 'My VK', error: 'date must be a valid date' },
    ]);
  });

  it.each([
    [
      { text: 'Hi', media: [], integrationIds: [], schedule: { type: 'now' } },
      'Выберите хотя бы один канал',
    ],
    [
      {
        text: '  ',
        media: [],
        integrationIds: ['vk-1'],
        schedule: { type: 'now' },
      },
      'Пустой пост',
    ],
    [
      {
        text: 'Hi',
        media: [],
        integrationIds: ['off-1'],
        schedule: { type: 'now' },
      },
      'Выбранные каналы недоступны — подключите их заново',
    ],
  ])('refuses %j', async (input, message) => {
    const { service } = make();

    await expect(service.publish('org-1', input as any, 'WEB')).rejects.toThrow(
      new QuickPostError(message)
    );
  });
});

describe('validationMessage', () => {
  it.each([
    [undefined, 'app.vezdepost.ru'],
    ['', 'app.vezdepost.ru'],
    ['https://app.example.test', 'app.example.test'],
  ])('with FRONTEND_URL %j sends to %s for settings', (value, address) => {
    vi.stubEnv('FRONTEND_URL', value);
    const message = validationMessage({
      ...validResult('MAX'),
      valid: false,
      settingsError: '',
    });
    vi.unstubAllEnvs();
    expect(message).toBe(
      `нужны настройки канала — опубликуйте его через ${address}`
    );
  });

  const failing = (code: string, limit?: number) => ({
    ...validResult('MAX'),
    contentError: 'Body exceeds the 4000-grapheme limit.',
    contentMessages: [
      { code, severity: 'error', limit, message: 'English text' },
    ],
  });

  // Verified adapters report limits as English diagnostics, not tooLong.
  it('words the shared content diagnostics in Russian', () => {
    expect(validationMessage(failing('text-too-long', 4000))).toBe(
      'слишком длинный текст (максимум 4000)'
    );
    expect(validationMessage(failing('too-many-media', 10))).toBe(
      'слишком много вложений (максимум 10)'
    );
    expect(validationMessage(failing('unsupported-media'))).toBe(
      'канал не принимает такие вложения'
    );
  });

  it('keeps the diagnostic text for codes it does not know', () => {
    expect(validationMessage(failing('something-new'))).toBe(
      'Body exceeds the 4000-grapheme limit.'
    );
  });
});
