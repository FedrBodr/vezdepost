import { describe, expect, it, vi } from 'vitest';
import { resolvePlatformCapabilityV2 } from './platform.capability.resolver';
import {
  normalizePlatformFields,
  normalizedFieldLimitValue,
  normalizedFieldMeasurementValue,
} from './platform.content.normalizers';
import { toMaxMessageHtml } from './max.constraints';
import { measureContent } from './platform.content.measurement';

const capability = (
  identifier: string,
  media: ReadonlyArray<{ type?: 'image' | 'video' }> = [],
  adapter = {
    editor: 'normal' as const,
    maximum: 5_000,
    stripRawUrls: false,
  }
) =>
  resolvePlatformCapabilityV2({
    identifier,
    settings: {},
    media,
    adapter,
  });

describe('normalizePlatformFields', () => {
  it('normalizes Telegram fields to its verified rich HTML subset', () => {
    expect(
      normalizePlatformFields({
        canonicalHtml: '<p>Hello <strong>world</strong></p>',
        settings: {},
        capability: capability('telegram'),
      })
    ).toEqual({
      body: { value: '<p>Hello <b>world</b></p>', facets: undefined },
    });
  });

  it('normalizes Slack fields to Slack mrkdwn', () => {
    expect(
      normalizePlatformFields({
        canonicalHtml: '<p>Hello <strong>world</strong></p>',
        settings: {},
        capability: capability('slack'),
      })
    ).toEqual({
      body: { value: 'Hello *world*', facets: undefined },
    });
  });

  it('maps canonical and provider-setting sources independently', () => {
    expect(
      normalizePlatformFields({
        canonicalHtml: '<p>Caption</p>',
        settings: { title: 'Photo title' },
        capability: capability('tiktok', [{ type: 'image' }]),
      })
    ).toEqual({
      title: { value: 'Photo title', facets: undefined },
      description: { value: 'Caption', facets: undefined },
    });
  });

  it('normalizes both Telegram media fields from immutable canonical HTML', () => {
    const canonicalHtml = '<p>Hello <strong>world</strong></p>';
    const settings = Object.freeze<Record<string, unknown>>({});

    expect(
      normalizePlatformFields({
        canonicalHtml,
        settings,
        capability: capability('telegram', [{ type: 'image' }]),
      })
    ).toEqual({
      body: { value: '<p>Hello <b>world</b></p>', facets: undefined },
      caption: { value: 'Hello <b>world</b>', facets: undefined },
    });
    expect(canonicalHtml).toBe('<p>Hello <strong>world</strong></p>');
    expect(settings).toEqual({});
  });

  it.each([
    [
      'telegram',
      '<p><b>real</b> <a href="https://example.com">label</a> <i>plain</i> ' +
        '&lt;strong&gt;literal&lt;/strong&gt; ' +
        '&lt;custom&gt;custom&lt;/custom&gt; &amp; ©</p>',
    ],
    [
      'max',
      '<strong>real</strong> <a href="https://example.com">label</a> <i>plain</i> ' +
        '&lt;strong&gt;literal&lt;/strong&gt; ' +
        '&lt;custom&gt;custom&lt;/custom&gt; &amp; ©',
    ],
  ])('%s keeps escaped tags inert', (identifier, expected) => {
    const canonicalHtml =
      '<p><strong>real</strong> ' +
      '<a href="https://example.com">label</a> <em>plain</em> ' +
      '&lt;strong&gt;literal&lt;/strong&gt; ' +
      '&lt;custom&gt;custom&lt;/custom&gt; &amp; &copy;</p>';

    expect(
      normalizePlatformFields({
        canonicalHtml,
        settings: {},
        capability: capability(identifier),
      }).body.value
    ).toBe(expected);
  });

  describe.each(['vk', 'vk-group'])('bold in %s', (identifier) => {
    const text = (canonicalHtml: string) =>
      normalizePlatformFields({
        canonicalHtml,
        settings: {},
        capability: capability(identifier),
      }).body.value;

    it.each([
      [
        'mixed Russian, Latin, digits, signs and emoji',
        '<p>До <strong>Скидка Sale 50% 🎉👍🏽 &amp; ещё, ok!</strong> после Sale 5</p>',
        'До Скидка 𝗦𝗮𝗹𝗲 𝟱𝟬% 🎉👍🏽 & ещё, 𝗼𝗸! после Sale 5',
      ],
      [
        'a link inside bold',
        '<p><strong>Buy <a href="https://e.com/Ab1?x=1&amp;y=2">Site 1</a> now</strong></p>',
        '𝗕𝘂𝘆 Site 1 — https://e.com/Ab1?x=1&y=2 𝗻𝗼𝘄',
      ],
      [
        'bold inside a link',
        '<p><a href="https://e.com/Ab1"><strong>Site 1</strong></a></p>',
        'Site 1 — https://e.com/Ab1',
      ],
      [
        'typed addresses',
        '<p><strong>See https://e.com/путь/Ab1 vk.com/club1 example.pro?a=1 me@mail.ru ok</strong></p>',
        '𝗦𝗲𝗲 https://e.com/путь/Ab1 vk.com/club1 example.pro?a=1 me@mail.ru 𝗼𝗸',
      ],
      [
        'hashtags',
        '<p><strong>New #Sale2026 #скидкаA1 #news@club_1 go</strong></p>',
        '𝗡𝗲𝘄 #Sale2026 #скидкаA1 #news@club_1 𝗴𝗼',
      ],
      [
        'mentions',
        '<p><strong>Hi @durov_1 [id1|Pavel D] [club1|Team], hi</strong></p>',
        '𝗛𝗶 @durov_1 [id1|Pavel D] [club1|Team], 𝗵𝗶',
      ],
      [
        'a token bold only in part',
        '<p>#<strong>Sale</strong> https://<strong>e.com</strong>/a x<strong>y</strong></p>',
        '#Sale https://e.com/a x𝘆',
      ],
      [
        'italic inside bold, line breaks, lists and paragraphs',
        '<p><strong>Big <em>news</em><br>two</strong></p><ul><li><p><strong>a</strong></p></li></ul><p><em>it</em></p>',
        '𝗕𝗶𝗴 𝗻𝗲𝘄𝘀\n𝘁𝘄𝗼\n\n- 𝗮\n\nit',
      ],
    ])('%s', (_name, html, expected) => {
      expect(text(html)).toBe(expected);
    });

    it('counts a unicode letter as one character of the limit', () => {
      const resolved = capability(identifier);
      const [field] = resolved.fields;
      expect(
        measureContent(
          normalizedFieldLimitValue(text('<p><strong>Sale</strong></p>'), field),
          field.limit!
        ).measured
      ).toBe(4);
    });
  });

  it('keeps bold on other unicode platforms as before', () => {
    expect(
      normalizePlatformFields({
        canonicalHtml: '<p><strong>Sale #A1</strong></p>',
        settings: {},
        capability: capability('linkedin'),
      }).body.value
    ).toBe('𝗦𝗮𝗹𝗲 #𝗔𝟭');
  });

  it.each(['vk', 'vk-group'])(
    '%s writes a link with its text as "text — address"',
    (identifier) => {
      expect(
        normalizePlatformFields({
          canonicalHtml:
            '<p>Read <a href="https://example.com/a?x=1&amp;y=2">our guide</a> and ' +
            '<a href="https://vezdepost.ru/">vezdepost.ru</a>, ' +
            '<a href="https://t.me/x"><strong>bold</strong> link</a>, ' +
            '<a href="mailto:hi@vezdepost.ru">hi@vezdepost.ru</a></p>',
          settings: {},
          capability: capability(identifier),
        }).body.value
      ).toBe(
        'Read our guide — https://example.com/a?x=1&y=2 and ' +
          'https://vezdepost.ru/, bold link — https://t.me/x, mailto:hi@vezdepost.ru'
      );
    }
  );

  it('keeps only the address of a link on other plain-text platforms', () => {
    expect(
      normalizePlatformFields({
        canonicalHtml: '<p>Read <a href="https://example.com">our guide</a></p>',
        settings: {},
        capability: capability('x'),
      }).body.value
    ).toBe('Read https://example.com');
  });

  it('keeps Max italic and strikethrough as the tags MAX formats', () => {
    expect(
      normalizePlatformFields({
        canonicalHtml:
          '<p><em>em</em> <i>i</i> <s>s</s> <del>del</del> <strike>strike</strike></p>',
        settings: {},
        capability: capability('max'),
      }).body.value
    ).toBe('<i>em</i> <i>i</i> <s>s</s> <s>del</s> <s>strike</s>');
  });

  it('preserves paragraphs, headings, links, and ordered and unordered lists in Markdown', () => {
    const markdown = capability('legacy-markdown', [], {
      editor: 'markdown',
      maximum: 5_000,
      stripRawUrls: false,
    });

    expect(
      normalizePlatformFields({
        canonicalHtml:
          '<h2>Heading</h2><p>Hello <strong>world</strong> <em>soft</em> <s>gone</s> ' +
          '<a href="https://x.test">site</a></p>' +
          '<ol start="3"><li>One</li><li>Two</li></ol><ul><li>Three</li></ul>',
        settings: {},
        capability: markdown,
      }).body.value
    ).toBe(
      '## Heading\nHello **world** *soft* ~~gone~~ [site](https://x.test)\n' +
        '3. One\n4. Two\n- Three'
    );
  });

  it('ignores formatting-only whitespace between Markdown list items', () => {
    const markdown = capability('legacy-markdown', [], {
      editor: 'markdown',
      maximum: 5_000,
      stripRawUrls: false,
    });

    expect(
      normalizePlatformFields({
        canonicalHtml:
          '<ol>\n  <li>One</li>\n  <li>Two</li>\n</ol>' +
          '<ul>\n  <li>Three</li>\n</ul>',
        settings: {},
        capability: markdown,
      }).body.value
    ).toBe('1. One\n2. Two\n- Three');
  });

  it('uses Slack link and emphasis syntax without treating it as CommonMark', () => {
    expect(
      normalizePlatformFields({
        canonicalHtml:
          '<h1>Heading</h1><p><strong>Bold</strong> <em>soft</em> <s>gone</s> ' +
          '<a href="https://x.test">site</a></p>',
        settings: {},
        capability: capability('slack'),
      }).body.value
    ).toBe('Heading\n*Bold* _soft_ ~gone~ <https://x.test|site>');
  });

  it('keeps decoded Slack control sequences inert', () => {
    expect(
      normalizePlatformFields({
        canonicalHtml: '<p>&lt;!channel&gt; &amp; team</p>',
        settings: {},
        capability: capability('slack'),
      }).body.value
    ).toBe('&lt;!channel&gt; &amp; team');

    expect(
      normalizePlatformFields({
        canonicalHtml: '<!channel> & team',
        settings: {},
        capability: capability('slack'),
      }).body.value
    ).toBe('&lt;!channel&gt; &amp; team');
  });

  it('escapes literal Markdown punctuation outside generated formatting', () => {
    const markdown = capability('legacy-markdown', [], {
      editor: 'markdown',
      maximum: 5_000,
      stripRawUrls: false,
    });

    expect(
      normalizePlatformFields({
        canonicalHtml:
          '<p>Literal *stars* [brackets] and <strong>bold</strong></p>',
        settings: {},
        capability: markdown,
      }).body.value
    ).toBe('Literal \\*stars\\* \\[brackets\\] and **bold**');

    expect(
      normalizePlatformFields({
        canonicalHtml: '*literal* [label]',
        settings: {},
        capability: markdown,
      }).body.value
    ).toBe('\\*literal\\* \\[label\\]');

    expect(
      normalizePlatformFields({
        canonicalHtml: '<p><s>gone ~~ literal</s></p>',
        settings: {},
        capability: markdown,
      }).body.value
    ).toBe('~~gone \\~\\~ literal~~');
  });

  it('escapes generated link destination delimiters per dialect', () => {
    const markdown = capability('legacy-markdown', [], {
      editor: 'markdown',
      maximum: 5_000,
      stripRawUrls: false,
    });
    const canonicalHtml = '<p><a href="https://example.com/a_(b)">site</a></p>';

    expect(
      normalizePlatformFields({
        canonicalHtml,
        settings: {},
        capability: markdown,
      }).body.value
    ).toBe('[site](https://example.com/a_\\(b\\))');
    expect(
      normalizePlatformFields({
        canonicalHtml: '<p><a href="https://example.com/a|b">site</a></p>',
        settings: {},
        capability: capability('slack'),
      }).body.value
    ).toBe('<https://example.com/a%7Cb|site>');
  });

  it.each([
    ['javascript:alert(1)', 'unsafe'],
    ['java&#x0A;script:alert(1)', 'obfuscated'],
    [' data:text/html,unsafe ', 'data'],
    ['vbscript:msgbox(1)', 'vbscript'],
  ])('renders unsafe generated link %s as inert text', (href, label) => {
    const markdown = capability('legacy-markdown', [], {
      editor: 'markdown',
      maximum: 5_000,
      stripRawUrls: false,
    });
    const canonicalHtml = `<p><a href="${href}">${label}</a></p>`;

    expect(
      normalizePlatformFields({
        canonicalHtml,
        settings: {},
        capability: markdown,
      }).body.value
    ).toBe(label);
    expect(
      normalizePlatformFields({
        canonicalHtml,
        settings: {},
        capability: capability('slack'),
      }).body.value
    ).toBe(label);
  });

  it('generates Markdown and Slack links only for allowed protocols', () => {
    const markdown = capability('legacy-markdown', [], {
      editor: 'markdown',
      maximum: 5_000,
      stripRawUrls: false,
    });
    const canonicalHtml =
      '<p><a href=" https://example.com/path ">web</a> ' +
      '<a href="mailto:user@example.com">mail</a></p>';

    expect(
      normalizePlatformFields({
        canonicalHtml,
        settings: {},
        capability: markdown,
      }).body.value
    ).toBe('[web](https://example.com/path) [mail](mailto:user@example.com)');
    expect(
      normalizePlatformFields({
        canonicalHtml,
        settings: {},
        capability: capability('slack'),
      }).body.value
    ).toBe('<https://example.com/path|web> <mailto:user@example.com|mail>');
  });

  it('retains first-wave plain-text structure, Unicode emphasis, and link targets', () => {
    expect(
      normalizePlatformFields({
        canonicalHtml:
          '<h2>Heading</h2><p>Intro<br>continued</p><ul><li>One</li>' +
          '<li><strong>Two</strong></li></ul><p>' +
          '<a href="https://x.test">Site</a></p>',
        settings: {},
        capability: capability('linkedin'),
      }).body.value
    ).toBe('Heading\n⠀\nIntro\ncontinued\n⠀\n- One\n- 𝗧𝘄𝗼\n⠀\nhttps://x.test');
  });

  it('retains tagless special characters exactly', () => {
    const canonicalHtml = 'AT&T < launch > landing &copy;';
    expect(
      normalizePlatformFields({
        canonicalHtml,
        settings: {},
        capability: capability('linkedin'),
      }).body.value
    ).toBe(canonicalHtml);
  });

  it('uses ordinary text for the all-unsupported none bridge', () => {
    const none = capability('legacy-none', [], {
      editor: 'none',
      maximum: 5_000,
      stripRawUrls: false,
    });
    const normal = capability('legacy-normal', [], {
      editor: 'normal',
      maximum: 5_000,
      stripRawUrls: false,
    });

    expect(none.fields[0].formatting.bold).toBe('unsupported');
    expect(
      normalizePlatformFields({
        canonicalHtml: '<p><strong>Bold</strong></p>',
        settings: {},
        capability: none,
      }).body.value
    ).toBe('Bold');
    expect(
      normalizePlatformFields({
        canonicalHtml: '<p><strong>Bold</strong></p>',
        settings: {},
        capability: normal,
      }).body.value
    ).toBe('𝗕𝗼𝗹𝗱');
  });

  it('retains the legacy HTML adapter structural subset', () => {
    const html = capability('legacy-html', [], {
      editor: 'html',
      maximum: 5_000,
      stripRawUrls: false,
    });
    const canonicalHtml =
      '<h1>Title</h1><h2>Subtitle</h2><ul><li>One</li>' +
      '<li><strong>Two</strong></li></ul>' +
      '<ol start="3"><li><em>Three</em> <s>gone</s></li></ol><p>Body</p>';

    expect(
      normalizePlatformFields({
        canonicalHtml,
        settings: {},
        capability: html,
      }).body.value
    ).toBe(canonicalHtml);
  });

  it('strips visible raw URLs across harmless inline markup when delivery requires it', () => {
    const stripping = capability('legacy-normal', [], {
      editor: 'normal',
      maximum: 280,
      stripRawUrls: true,
    });

    expect(
      normalizePlatformFields({
        canonicalHtml: '<p>https://exa<span>mple</span>.com/path</p>',
        settings: {},
        capability: stripping,
      }).body.value
    ).toBe('');
  });

  it('does not join or remove a URL split across block boundaries', () => {
    const stripping = capability('legacy-normal', [], {
      editor: 'normal',
      maximum: 280,
      stripRawUrls: true,
    });

    expect(
      normalizePlatformFields({
        canonicalHtml: '<p>https://exa</p><p>mple-path</p>',
        settings: {},
        capability: stripping,
      }).body.value
    ).toBe('https://exa\n\nmple-path');
  });

  it('strips Markdown visible URLs before escaping while retaining link metadata', () => {
    const markdown = capability('legacy-markdown', [], {
      editor: 'markdown',
      maximum: 5_000,
      stripRawUrls: true,
    });

    expect(
      normalizePlatformFields({
        canonicalHtml: '<p>Read https://example.com/a-b now</p>',
        settings: {},
        capability: markdown,
      }).body.value
    ).toBe('Read now');
    expect(
      normalizePlatformFields({
        canonicalHtml:
          '<p><a href="https://example.com/path">Read more</a></p>',
        settings: {},
        capability: markdown,
      }).body.value
    ).toBe('[Read more](https://example.com/path)');
  });

  const blueskyCapability = (stripRawUrls = false) => ({
    identifier: 'bluesky',
    profileIdentifier: 'bluesky',
    verification: 'verified',
    evidenceDate: '2026-08-21',
    variant: 'post',
    fields: [
      {
        key: 'body',
        label: 'Body',
        required: false,
        source: 'canonical-editor',
        dialect: 'bluesky-facets',
        formatting: {
          bold: 'unsupported',
          underline: 'unsupported',
          italic: 'unsupported',
          strike: 'unsupported',
          links: 'native',
          lists: 'plain',
          orderedLists: 'plain',
          headings: 'plain',
        },
      },
    ],
    structuredFields: [],
    media: { type: 'optional' },
    delivery: { longMediaText: 'not-applicable', stripRawUrls },
    diagnostics: [],
  });

  it('emits utf8 byte-indexed link facets for bluesky', () => {
    const result = normalizePlatformFields({
      canonicalHtml: '<p>see <a href="https://example.com">this</a> 😀</p>',
      settings: {},
      capability: blueskyCapability(),
    });
    const prefix = 'see this 😀';
    expect(result.body.value).toBe(prefix);
    expect(result.body.facets).toEqual([
      {
        index: { byteStart: 4, byteEnd: 8 },
        features: [
          { $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com' },
        ],
      },
    ]);
  });

  it('omits facets when no link is present', () => {
    const result = normalizePlatformFields({
      canonicalHtml: '<p>plain words</p>',
      settings: {},
      capability: blueskyCapability(),
    });
    expect(result.body.facets).toBeUndefined();
  });

  it('anchors a duplicate-label facet to the linked occurrence, not an earlier match', () => {
    const result = normalizePlatformFields({
      canonicalHtml: '<p>this <a href="https://a.example">this</a></p>',
      settings: {},
      capability: blueskyCapability(),
    });
    expect(result.body.value).toBe('this this');
    expect(result.body.facets).toEqual([
      {
        index: { byteStart: 5, byteEnd: 9 },
        features: [
          { $type: 'app.bsky.richtext.facet#link', uri: 'https://a.example' },
        ],
      },
    ]);
  });

  it('emits at most one facet when anchors nest in the source markup', () => {
    const result = normalizePlatformFields({
      canonicalHtml:
        '<p><a href="https://outer.example"><a href="https://inner.example">link</a></a></p>',
      settings: {},
      capability: blueskyCapability(),
    });
    expect(result.body.value).toBe('link');
    expect(result.body.facets).toEqual([
      {
        index: { byteStart: 0, byteEnd: 4 },
        features: [
          {
            $type: 'app.bsky.richtext.facet#link',
            uri: 'https://inner.example',
          },
        ],
      },
    ]);
  });

  it('drops bare URLs that partially overlap an anchored facet range', () => {
    const result = normalizePlatformFields({
      canonicalHtml:
        '<p><a href="https://go.example">see https://shor</a>t.example/path now</p>',
      settings: {},
      capability: blueskyCapability(),
    });
    expect(result.body.value).toBe('see https://short.example/path now');
    expect(result.body.facets).toEqual([
      {
        index: { byteStart: 0, byteEnd: 16 },
        features: [
          { $type: 'app.bsky.richtext.facet#link', uri: 'https://go.example' },
        ],
      },
    ]);
  });

  it('emits an anchor facet after a mention conversion shortens the text', () => {
    const result = normalizePlatformFields({
      canonicalHtml:
        '<p>Hi <span data-mention-id="42">Alexander Smith</span> <a href="https://example.com">link</a></p>',
      settings: {},
      capability: blueskyCapability(),
      convertMentionFunction: (id) => `@a-${id}`,
    });
    expect(result.body.value).toBe('Hi @a-42 link');
    expect(result.body.facets).toEqual([
      {
        index: { byteStart: 9, byteEnd: 13 },
        features: [
          {
            $type: 'app.bsky.richtext.facet#link',
            uri: 'https://example.com',
          },
        ],
      },
    ]);
  });

  it('emits facets for anchors on both sides of a length-shortening mention', () => {
    const result = normalizePlatformFields({
      canonicalHtml:
        '<p><a href="https://one.example">one</a> <span data-mention-id="7">Long Display Name</span> <a href="https://two.example">two</a></p>',
      settings: {},
      capability: blueskyCapability(),
      convertMentionFunction: (id) => `@u-${id}`,
    });
    expect(result.body.value).toBe('one @u-7 two');
    expect(result.body.facets).toEqual([
      {
        index: { byteStart: 0, byteEnd: 3 },
        features: [
          {
            $type: 'app.bsky.richtext.facet#link',
            uri: 'https://one.example',
          },
        ],
      },
      {
        index: { byteStart: 9, byteEnd: 12 },
        features: [
          {
            $type: 'app.bsky.richtext.facet#link',
            uri: 'https://two.example',
          },
        ],
      },
    ]);
  });

  it('renders discord fields through the markdown path', () => {
    expect(
      normalizePlatformFields({
        canonicalHtml: '<p>Hello <strong>world</strong> <s>gone</s></p>',
        settings: {},
        capability: capability('discord'),
      })
    ).toEqual({
      body: { value: 'Hello **world** ~~gone~~', facets: undefined },
    });
  });

  it('renders lemmy body through the markdown path while passing its title setting through', () => {
    expect(
      normalizePlatformFields({
        canonicalHtml: '<p>Hello <strong>world</strong></p>',
        settings: { title: 'Lemmy title' },
        capability: capability('lemmy'),
      })
    ).toEqual({
      title: { value: 'Lemmy title', facets: undefined },
      body: { value: 'Hello **world**', facets: undefined },
    });
  });

  it('renders medium and devto article bodies through the markdown path', () => {
    for (const identifier of ['medium', 'devto'] as const) {
      expect(
        normalizePlatformFields({
          canonicalHtml: '<p>Hello <strong>world</strong></p>',
          settings: {},
          capability: capability(identifier),
        }).body.value
      ).toBe('Hello **world**');
    }
  });

  describe('paragraph spacing', () => {
    const blockCanonical =
      '<h2>Heading</h2><p>Intro</p><p>Second</p>' +
      '<ul><li>One</li><li>Two</li></ul><p>After</p>';
    const spaced = 'Heading\n\nIntro\n\nSecond\n\n- One\n- Two\n\nAfter';

    it('keeps blank lines between paragraphs and tight list items on plain platforms', () => {
      expect(
        normalizePlatformFields({
          canonicalHtml: blockCanonical,
          settings: {},
          capability: capability('tumblr'),
        }).body.value
      ).toBe(spaced);
    });

    it('protects LinkedIn blank lines with an invisible spacer character', () => {
      expect(
        normalizePlatformFields({
          canonicalHtml: blockCanonical,
          settings: {},
          capability: capability('linkedin'),
        }).body.value
      ).toBe(spaced.replaceAll('\n\n', '\n⠀\n'));
    });

    it('separates Telegram paragraphs with blank lines and keeps native rich blocks', () => {
      expect(
        normalizePlatformFields({
          canonicalHtml: blockCanonical,
          settings: {},
          capability: capability('telegram'),
        }).body.value
      ).toBe(
        '<h2>Heading</h2>\n\n<p>Intro</p>\n\n<p>Second</p>\n\n<ul><li>One</li><li>Two</li></ul>\n\n<p>After</p>'
      );
    });

    it('degrades Max headings to strong', () => {
      expect(
        normalizePlatformFields({
          canonicalHtml: blockCanonical,
          settings: {},
          capability: capability('max'),
        }).body.value
      ).toBe(
        '<strong>Heading</strong>\n\nIntro\n\nSecond\n\n- One\n- Two\n\nAfter'
      );
    });

    it('keeps single newlines between paragraphs when the source used line breaks only', () => {
      expect(
        normalizePlatformFields({
          canonicalHtml: '<p>One<br>Two</p>',
          settings: {},
          capability: capability('tumblr'),
        }).body.value
      ).toBe('One\nTwo');
    });
  });

  describe('line breaks inside a paragraph', () => {
    const canonicalHtml = '<p>One<br>Two</p><p>Three</p>';
    const message = (
      identifier: string,
      editor: 'normal' | 'markdown' | 'html'
    ) => {
      const fields = normalizePlatformFields({
        canonicalHtml,
        settings: {},
        capability: resolvePlatformCapabilityV2({
          identifier,
          settings: {},
          media: [],
          adapter: { editor, maximum: 5_000, stripRawUrls: false },
        }),
      });
      return (fields.body ?? fields.caption ?? fields.description).value;
    };

    it.each(['vk', 'vk-group', 'tumblr', 'bluesky', 'nostr', 'mastodon'])(
      'keeps the break as one newline and the paragraph as a blank line on %s',
      (identifier) => {
        expect(message(identifier, 'normal')).toBe('One\nTwo\n\nThree');
      }
    );

    it('keeps the break tight next to the protected LinkedIn blank line', () => {
      expect(message('linkedin', 'normal')).toBe('One\nTwo\n⠀\nThree');
    });

    it('keeps unicode bold on both sides of a break', () => {
      const bold = (html: string) =>
        normalizePlatformFields({
          canonicalHtml: html,
          settings: {},
          capability: capability('linkedin'),
        }).body.value;

      expect(bold('<p><strong>One<br>Two</strong></p>')).toBe(
        `${bold('<p><strong>One</strong></p>')}\n${bold(
          '<p><strong>Two</strong></p>'
        )}`
      );
      expect(bold('<p><strong>One</strong></p>')).not.toBe('One');
    });

    it('keeps the break as an explicit tag in a Telegram rich message', () => {
      expect(message('telegram', 'html')).toBe(
        '<p>One<br/>Two</p>\n\n<p>Three</p>'
      );
    });

    it('keeps the break as one newline on Max', () => {
      expect(message('max', 'html')).toBe('One\nTwo\n\nThree');
    });

    it.each(['wordpress', 'listmonk', 'telegram-stories'])(
      'keeps the break tag in the html of %s instead of gluing the lines',
      (identifier) => {
        expect(message(identifier, 'html')).toBe(
          '<p>One<br>Two</p><p>Three</p>'
        );
      }
    );

    it.each(['devto', 'hashnode', 'lemmy', 'discord'])(
      'keeps the break as a newline in the markdown of %s',
      (identifier) => {
        expect(message(identifier, 'markdown')).toBe('One\nTwo\nThree');
      }
    );
  });

  describe('telegram rich html', () => {
    const richCapability = capability('telegram');

    it('keeps headings, lists, italic, and strikethrough as rich tags', () => {
      expect(
        normalizePlatformFields({
          canonicalHtml:
            '<h1>Title</h1><p>Intro</p><p>Second</p>' +
            '<ul><li>One</li><li>Two</li></ul>' +
            '<ol start="3"><li>First</li><li>Second</li></ol>' +
            '<p><em>soft</em> <s>gone</s> <strong>bold</strong> ' +
            '<u>under</u> <a href="https://x.test">link</a></p>',
          settings: {},
          capability: richCapability,
        }).body.value
      ).toBe(
        '<h1>Title</h1>\n\n<p>Intro</p>\n\n<p>Second</p>\n\n' +
          '<ul><li>One</li><li>Two</li></ul>\n\n' +
          '<ol start="3"><li>First</li><li>Second</li></ol>\n\n' +
          '<p><i>soft</i> <s>gone</s> <b>bold</b> <u>under</u> ' +
          '<a href="https://x.test">link</a></p>'
      );
    });

    it('preserves supported caption marks and degrades ordered lists to readable text', () => {
      const media = [{ type: 'image' as const }];

      expect(
        normalizePlatformFields({
          canonicalHtml:
            '<p><em>soft</em> <s>gone</s> ' +
            '<a href="https://x.test">link</a></p>' +
            '<ol><li>First</li><li>Second</li></ol>',
          settings: {},
          media,
          capability: capability('telegram', media),
        }).caption.value
      ).toBe(
        '<i>soft</i> <s>gone</s> <a href="https://x.test">link</a>\n\n' +
          '- First\n- Second'
      );
    });

    it('keeps unsafe Telegram caption links inert', () => {
      const media = [{ type: 'image' as const }];

      expect(
        normalizePlatformFields({
          canonicalHtml: '<p><a href="javascript:alert(1)">unsafe</a></p>',
          settings: {},
          media,
          capability: capability('telegram', media),
        }).caption.value
      ).toBe('unsafe');
    });

    it('prepends image media as public img blocks', () => {
      expect(
        normalizePlatformFields({
          canonicalHtml: '<p>Hello</p>',
          settings: {},
          media: [
            {
              type: 'image' as const,
              path: 'https://app.vezdepost.ru/uploads/2026/08/15/x.jpg',
            },
          ],
          capability: richCapability,
        }).body.value
      ).toBe(
        '<img src="https://app.vezdepost.ru/uploads/2026/08/15/x.jpg"/>\n\n<p>Hello</p>'
      );
    });

    it('escapes literal html characters and decodes entities in text', () => {
      expect(
        normalizePlatformFields({
          canonicalHtml: '<p>AT&amp;T &lt;launch&gt; tag</p>',
          settings: {},
          capability: richCapability,
        }).body.value
      ).toBe('<p>AT&amp;T &lt;launch&gt; tag</p>');
    });

    it('measures rich values without counting tags', () => {
      const value = normalizePlatformFields({
        canonicalHtml: `<h1>Title</h1><p>${'x'.repeat(50)}</p>`,
        settings: {},
        capability: richCapability,
      }).body.value;
      expect(
        normalizedFieldMeasurementValue(value, richCapability.fields[0])
      ).toBe(`Title\n\n${'x'.repeat(50)}`);
    });
  });

  describe('max message html', () => {
    const maxCapability = capability('max');
    const value = normalizePlatformFields({
      canonicalHtml:
        '<p><strong>Bold</strong> <a href="https://example.com/long/path">link</a></p><p>Next</p>',
      settings: {},
      capability: maxCapability,
    }).body.value;

    it('checks the MAX limit on the HTML the provider sends', () => {
      const limitValue = normalizedFieldLimitValue(
        value,
        maxCapability.fields[0]
      );
      expect(limitValue).toBe(toMaxMessageHtml(value));
      expect(limitValue).toBe(
        '<b>Bold</b> <a href="https://example.com/long/path">link</a>\n\nNext'
      );
    });

    it('keeps the visible text as the measurement value', () => {
      expect(
        normalizedFieldMeasurementValue(value, maxCapability.fields[0])
      ).toBe('Bold link\n\nNext');
    });

    it('checks other html limits on the visible text', () => {
      const html = capability('wordpress');
      const field = html.fields.find(({ dialect }) => dialect === 'html')!;
      expect(normalizedFieldLimitValue('<p><b>Hi</b></p>', field)).toBe('Hi');
    });
  });

  it('converts mentions without rewriting the canonical source', () => {
    const canonicalHtml =
      '<p>Hello <span data-mention-id="42">Alice</span></p>';
    const convertMentionFunction = vi.fn(
      (id: string, name: string) => `@${name.toLowerCase()}-${id}`
    );

    expect(
      normalizePlatformFields({
        canonicalHtml,
        settings: {},
        capability: capability('linkedin'),
        convertMentionFunction,
      }).body.value
    ).toBe('Hello @alice-42');
    expect(convertMentionFunction).toHaveBeenCalledWith('42', 'Alice');
    expect(canonicalHtml).toBe(
      '<p>Hello <span data-mention-id="42">Alice</span></p>'
    );
  });
});
