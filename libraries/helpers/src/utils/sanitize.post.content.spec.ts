import { describe, expect, it } from 'vitest';
import {
  postContentDepth,
  removeForeignImages,
  sanitizePostContent,
  sanitizeQuickPostContent,
} from './sanitize.post.content';

describe('sanitizePostContent', () => {
  it('keeps inline italic and strikethrough marks', () => {
    const html =
      '<p><em>italic</em> <i>also italic</i> <s>strike</s> <strike>also strike</strike> <del>deleted</del></p>';

    expect(sanitizePostContent(html)).toBe(html);
  });

  it('keeps ordered lists with list items', () => {
    const html = '<ol><li>one</li><li>two</li></ol>';

    expect(sanitizePostContent(html)).toBe(html);
  });

  it('keeps previously supported formatting', () => {
    const html =
      '<h1>Title</h1><p><strong>bold</strong> <u>underline</u> <a href="https://example.com">link</a></p><ul><li>item</li></ul>';

    expect(sanitizePostContent(html)).toBe(html);
  });

  it('removes disallowed tags and scripts', () => {
    const html = '<p>safe</p><script>alert(1)</script><style>x</style><p>tail</p>';

    expect(sanitizePostContent(html)).toBe('<p>safe</p><p>tail</p>');
  });

  it('keeps nested formatting inside ordered list items', () => {
    const html = '<ol><li><em>a</em> and <strong>b</strong></li></ol>';

    expect(sanitizePostContent(html)).toBe(html);
  });

  it('drops javascript urls', () => {
    expect(sanitizePostContent('<a href="javascript:alert(1)">x</a>')).toBe(
      '<a>x</a>'
    );
  });
});

describe('sanitizeQuickPostContent', () => {
  it('keeps the mobile panel markup', () => {
    const html =
      '<p><strong>b</strong> <em>i</em><br><a href="https://vezdepost.ru">l</a></p><ul><li><p>one</p></li></ul><ol><li><p>two</p></li></ol>';
    expect(sanitizeQuickPostContent(html)).toBe(html);
  });

  it('drops a remote image and every tag the panel cannot make, keeping text', () => {
    expect(
      sanitizeQuickPostContent(
        '<p>x</p><img src="https://evil.test/p.gif"><h1>T</h1><span class="font-bold">s</span><u>u</u><mark data-thread-ids="1">m</mark>'
      )
    ).toBe('<p>x</p>Tsum');
  });

  it('keeps only http(s) links and drops other attributes', () => {
    expect(
      sanitizeQuickPostContent(
        '<a href="mailto:a@b.ru">m</a><a href="javascript:alert(1)">j</a><a href="/x">r</a><a href="https://a.ru" target="_blank" class="c" onclick="x()">h</a><p onclick="x()">t<script>alert(1)</script></p>'
      )
    ).toBe('<a>m</a><a>j</a><a>r</a><a href="https://a.ru">h</a><p>t</p>');
  });
});

describe('postContentDepth', () => {
  it('measures nesting without recursion, even 5000 levels deep', () => {
    expect(postContentDepth('<p>a <strong>b</strong></p>')).toBe(3);
    const deep = '<span>'.repeat(5000) + 'x' + '</span>'.repeat(5000);
    expect(postContentDepth(deep)).toBe(5001);
  });

  it.each(['template', 'noscript', 'col', 'base><col', 'frameset'])(
    'counts what follows %s',
    (tag) => {
      expect(
        postContentDepth(`x<${tag}>${'<div>'.repeat(40)}x`)
      ).toBeGreaterThan(40);
    }
  );
});

describe('removeForeignImages', () => {
  const isStored = (src: string) => src.startsWith('https://ours.test/');

  it('returns content without foreign pictures exactly as it came', () => {
    const content =
      '<P>a & b<br/>c</P><img src="https://ours.test/a.png" alt="x">\n';
    expect(removeForeignImages(content, isStored)).toEqual({
      content,
      removed: 0,
    });
  });

  it('removes the foreign pictures and keeps ours and the text', () => {
    expect(
      removeForeignImages(
        '<p>one<img src="https://other.test/1.png"></p><img src="https://ours.test/a.png"><ul><li><p>two<img src="https://other.test/2.png"></p></li></ul>',
        isStored
      )
    ).toEqual({
      content:
        '<p>one</p><img src="https://ours.test/a.png"><ul><li><p>two</p></li></ul>',
      removed: 2,
    });
  });

  it('removes a picture without an address and one written in capitals', () => {
    expect(
      removeForeignImages('<p>x<img><IMG SRC=https://other.test/1.png></p>', isStored)
    ).toEqual({ content: '<p>x</p>', removed: 2 });
  });
});
