/// <reference lib="es2022.intl" />

import striptags from 'striptags';
import type { ContentLimit } from './platform.capability.types';
import { convertHtmlStructureToText } from './html.structure';

// MAX checks its text limit on the HTML string it receives (tags, link
// addresses and entities included), not on the visible text: a post with
// 3504 visible characters was rejected as "Field 'text' size (5598) must be
// at most 4000".
export const MAX_TEXT_LIMIT = {
  max: 4_000,
  unit: 'utf16-code-units',
  source: 'platform',
  measuredOn: 'max-message-html',
} as const satisfies ContentLimit;

// The exact `text` the MAX provider sends with format: 'html'. Paragraphs are
// separated by a blank line, like in Telegram: normalized content already has
// them as text and stays as is, block markup follows the same shared rule.
export const toMaxMessageHtml = (message: string): string =>
  striptags(convertHtmlStructureToText(message || ''), [
    'b',
    'strong',
    'i',
    's',
    'u',
    'a',
  ])
    .replace(/<strong>/g, '<b>')
    .replace(/<\/strong>/g, '</b>');

export const maxTextTooLongMessage = (measured: number, limit: number) =>
  `Пост длиннее лимита MAX: ${measured} из ${limit} знаков с учётом форматирования. MAX считает не только видимый текст, но и адреса ссылок и выделение жирным. Сократите текст, уберите часть ссылок или выделений либо разбейте пост на несколько.`;

export const maxTextSplitMessage = (
  measured: number,
  limit: number,
  messages: number
) =>
  `Пост длиннее одного сообщения MAX (${measured} из ${limit} знаков с учётом ссылок и выделений). Уйдёт ${messages} сообщениями подряд, медиа — в первом.`;

// The tags MAX accepts and the entities; everything else is text.
const MARKUP =
  /<\/?[a-z](?:"[^"]*"|'[^']*'|[^>"'])*>|&(?:#\d+|#x[\da-f]+|\w+);/gi;
const SENTENCE_END = /[.!?…]["'»”’)\]]*$/;

type OpenTag = { tag: string; name: string };
type Edge = { at: number; open: readonly OpenTag[] };
// A place between two visible characters: a message can end at `end` and the
// next one start at `start`, the whitespace and tags in between are dropped.
type Break = { end: Edge; start: Edge; level: number };

// From the best place to cut to the worst one. Links stay whole while they can.
const breakLevel = (gap: string, before: string, insideLink: boolean) => {
  const spaced = /[^\u00a0]/.test(gap);
  if (insideLink) {
    return spaced ? 5 : 6;
  }
  if (!spaced) {
    return 4;
  }
  const newLines = gap.split('\n').length - 1;
  if (newLines) {
    return newLines > 1 ? 0 : 1;
  }
  return SENTENCE_END.test(before) ? 2 : 3;
};
const WORST_LEVEL = 6;

const findBreaks = (html: string) => {
  const breaks: Break[] = [];
  let open: readonly OpenTag[] = [];
  let first: Edge | undefined;
  let last: Edge | undefined;
  let gap = '';
  let before = '';

  const visit = (value: string, at: number) => {
    if (/^(?:\s+|&nbsp;|&#160;|&#xa0;)$/i.test(value)) {
      gap += /^\s/.test(value) ? value : '\u00a0';
      return;
    }
    const start = { at, open };
    if (last) {
      const insideLink = last.open.some(
        (item) => item.name === 'a' && open.includes(item)
      );
      breaks.push({
        end: last,
        start,
        level: breakLevel(gap, before, insideLink),
      });
    }
    first = first || start;
    last = { at: at + value.length, open };
    before = (gap ? '' : before.slice(-10)) + value;
    gap = '';
  };

  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const visitText = (from: number, to: number) => {
    for (const { segment, index } of segmenter.segment(html.slice(from, to))) {
      visit(segment, from + index);
    }
  };

  let cursor = 0;
  for (const match of html.matchAll(MARKUP)) {
    const [token] = match;
    visitText(cursor, match.index);
    cursor = match.index + token.length;
    if (token.startsWith('&')) {
      visit(token, match.index);
    } else if (token.startsWith('</')) {
      open = open.slice(0, -1);
    } else {
      const name = /^<([a-z]+)/i.exec(token)![1].toLowerCase();
      open = [...open, { tag: token, name }];
    }
  }
  visitText(cursor, html.length);
  return { breaks, first, last };
};

/**
 * Cuts the message HTML into messages that fit the MAX limit: between
 * paragraphs, then lines, sentences and words. A block that does not fit one
 * message on its own is cut inside, so a short heading is not sent alone. Tags
 * open at a cut are closed and opened again in the next message. A part stays
 * over the limit only when a single link address does not fit.
 */
export const splitMaxMessageHtml = (
  html: string,
  limit: number = MAX_TEXT_LIMIT.max
): string[] => {
  if (html.length <= limit) {
    return [html];
  }
  const { breaks, first, last } = findBreaks(html);
  if (!first || !last) {
    return [html];
  }

  const render = (from: Edge, to: Edge) =>
    from.open.map(({ tag }) => tag).join('') +
    html.slice(from.at, to.at) +
    [...to.open]
      .reverse()
      .map(({ name }) => `</${name}>`)
      .join('');
  const fits = (from: Edge, to: Edge) =>
    to.at - from.at <= limit && render(from, to).length <= limit;

  const parts: string[] = [];
  let start = first;
  let index = 0;
  while (!fits(start, last)) {
    let reach = index;
    while (reach < breaks.length && fits(start, breaks[reach].end)) {
      reach += 1;
    }
    if (reach === index) {
      break;
    }
    let cut = reach - 1;
    for (let level = 0; level < WORST_LEVEL; level += 1) {
      let candidate = reach - 1;
      while (candidate >= index && breaks[candidate].level > level) {
        candidate -= 1;
      }
      if (candidate < index) {
        continue;
      }
      const next = breaks.find(
        (item, position) => position > candidate && item.level <= level
      );
      if (fits(breaks[candidate].start, next?.end ?? last)) {
        cut = candidate;
        break;
      }
    }
    parts.push(render(start, breaks[cut].end));
    start = breaks[cut].start;
    index = cut + 1;
  }
  return [...parts, render(start, last)];
};
