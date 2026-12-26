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
