import { describe, expect, it } from 'vitest';
import { splitMaxMessageHtml, toMaxMessageHtml } from './max.constraints';

describe('toMaxMessageHtml', () => {
  it('separates paragraphs with a blank line', () => {
    expect(toMaxMessageHtml('<p>One</p><p>Two</p>')).toBe('One\n\nTwo');
    expect(toMaxMessageHtml('<p>One<br>same</p><p></p><p>Two</p>')).toBe(
      'One\nsame\n\nTwo'
    );
  });

  it('leaves normalized text as it is', () => {
    const text = 'One\n\n<strong>Two</strong>\n- three &lt;p&gt;\n';
    expect(toMaxMessageHtml(text)).toBe(
      'One\n\n<b>Two</b>\n- three &lt;p&gt;\n'
    );
    expect(toMaxMessageHtml('')).toBe('');
  });
});

describe('splitMaxMessageHtml', () => {
  const visible = (html: string) => html.replace(/<[^>]*>/g, '');
  const squash = (html: string) => visible(html).replace(/\s+/g, '');

  // Every opened tag is closed in the same message, in the right order.
  const expectWellFormed = (html: string) => {
    const open: string[] = [];
    for (const [, slash, name] of html.matchAll(/<(\/?)([a-z]+)[^>]*>/g)) {
      if (slash) {
        expect(open.pop()).toBe(name);
      } else {
        open.push(name);
      }
    }
    expect(open).toEqual([]);
  };
  const expectMessages = (parts: string[], html: string, limit = 4_000) => {
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(limit);
      expect(visible(part).trim()).not.toBe('');
      expectWellFormed(part);
    }
    expect(parts.map(squash).join('')).toBe(squash(html));
  };

  it('returns a text that fits as it is', () => {
    const html = `${'a'.repeat(3_999)}\n`;
    expect(splitMaxMessageHtml(html)).toEqual([html]);
    expect(splitMaxMessageHtml('')).toEqual(['']);
  });

  // WOK-884: an events list of 2300 visible and 4850 HTML characters
  it('splits the events list between lines, links and bold whole', () => {
    const line =
      '🔴<b>19:00 | </b><a href="https://t.me/channel_name/1479"><b>Лекция в клубе</b></a><b>.</b> Бар. <b>Бесплатно</b>';
    const html = Array(40).fill(line).join('\n');
    expect(html.length).toBeGreaterThan(4_500);
    const parts = splitMaxMessageHtml(html);

    expect(parts).toHaveLength(2);
    expect(parts.join('\n')).toBe(html);
    expectMessages(parts, html);
  });

  it('prefers paragraphs to lines', () => {
    const html = 'one\n\ntwo\nthree\n\nfour';
    expect(splitMaxMessageHtml(html, 16)).toEqual([
      'one\n\ntwo\nthree',
      'four',
    ]);
    expect(splitMaxMessageHtml(html, 12)).toEqual([
      'one',
      'two\nthree',
      'four',
    ]);
  });

  it('cuts a long paragraph between sentences and keeps its heading', () => {
    const sentence = 'Это обычное предложение без переносов.';
    const html = `<b>Заголовок</b>\n\n${Array(150).fill(sentence).join(' ')}`;
    const parts = splitMaxMessageHtml(html);

    expect(parts).toHaveLength(2);
    expect(parts[0].startsWith(`<b>Заголовок</b>\n\n${sentence}`)).toBe(true);
    expect(parts[0].endsWith('.')).toBe(true);
    expect(parts[1].startsWith('Это')).toBe(true);
    expectMessages(parts, html);
  });

  it('cuts text without spaces between whole characters', () => {
    const html = `a${'👩‍👩‍👧'.repeat(600)}&amp;${'x'.repeat(4_000)}`;
    const parts = splitMaxMessageHtml(html);

    expectMessages(parts, html);
    expect(parts[0]).toMatch(/^a(?:👩‍👩‍👧)+$/u);
  });

  it('never cuts an entity', () => {
    const html = '&amp;'.repeat(1_000);
    const parts = splitMaxMessageHtml(html);

    expect(parts).toEqual(['&amp;'.repeat(800), '&amp;'.repeat(200)]);
  });

  it.each([3_900, 3_950, 3_970, 3_990, 3_999, 4_000])(
    'moves a link on the border to the next message whole (%i)',
    (before) => {
      const link =
        '<a href="https://example.com/?a=1>2&amp;b=2">текст из слов</a>';
      const html = `${'x'.repeat(before)}${link} хвост ${'слово '.repeat(20)}`;
      const parts = splitMaxMessageHtml(html);

      expect(parts).toHaveLength(2);
      expect(parts.filter((part) => part.includes(link))).toHaveLength(1);
      expect(parts.join('').match(/<a /g)).toHaveLength(1);
      for (const part of parts) {
        expect(part.length).toBeLessThanOrEqual(4_000);
      }
    }
  );

  it('closes and reopens formatting around a cut', () => {
    expect(
      splitMaxMessageHtml('<b>one <i>two\n\nthree</i></b> four', 26)
    ).toEqual(['<b>one <i>two</i></b>', '<b><i>three</i></b> four']);
  });

  it('cuts inside a link only when it does not fit one message', () => {
    const html = `<a href="https://example.com">${'слово '.repeat(900)}</a>`;
    const parts = splitMaxMessageHtml(html);

    expect(parts).toHaveLength(2);
    for (const part of parts) {
      expect(part).toMatch(
        /^<a href="https:\/\/example\.com">слово.*слово<\/a>$/
      );
    }
    expectMessages(parts, html);
  });

  it('sends no message of blank lines only', () => {
    const html = `${'a'.repeat(3_990)}\n\n&#160;\n\n&#160;${'\n'.repeat(20)}`;
    expect(splitMaxMessageHtml(html)).toEqual(['a'.repeat(3_990)]);
  });

  it('leaves a part over the limit when one address does not fit', () => {
    const html = `text <a href="https://example.com/${'a'.repeat(
      4_000
    )}">x</a>`;
    expect(splitMaxMessageHtml(html).some((part) => part.length > 4_000)).toBe(
      true
    );
  });
});
