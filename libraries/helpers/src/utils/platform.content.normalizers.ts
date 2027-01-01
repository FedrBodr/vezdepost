import { parseFragment, serialize } from 'parse5';
import type {
  ResolvedPlatformCapabilityV2,
  TextFieldCapability,
} from './platform.capability.types';
import { convertHtmlStructureToText } from './html.structure';
import { getHttpUrlRanges, stripLinks, type HttpUrlRange } from './strip.links';
import {
  convertMention,
  stripHtmlValidation,
  toUnicodeBold,
} from './strip.html.validation';
import { normalizeVerifiedHtml } from './verified.html.normalization';
import {
  renderTelegramRichHtml,
  telegramRichMeasurementValue,
  telegramRichMediaEligible,
  type TelegramRichMedia,
} from './telegram.rich.normalization';
import { splitMaxMessageHtml, toMaxMessageHtml } from './max.constraints';

type HtmlAttribute = {
  name: string;
  value: string;
};

type HtmlNode = {
  nodeName: string;
  tagName?: string;
  attrs?: HtmlAttribute[];
  value?: string;
  childNodes?: HtmlNode[];
  content?: HtmlNode;
};

type TextNodeRange = {
  node: HtmlNode;
  start: number;
  end: number;
};

type RenderToken = string | typeof STRUCTURAL_BOUNDARY;

type RenderStyle = 'markdown' | 'slack-mrkdwn';

export type NormalizedPlatformField = {
  value: string;
  facets?: readonly unknown[];
};

export type NormalizePlatformFieldsInput = {
  canonicalHtml: string;
  settings: Readonly<Record<string, unknown>>;
  capability: ResolvedPlatformCapabilityV2;
  media?: ReadonlyArray<TelegramRichMedia>;
  convertMentionFunction?: (idOrHandle: string, name: string) => string;
};

const STRUCTURAL_BOUNDARY = Symbol('structural-boundary');

const getChildNodes = (node: HtmlNode): HtmlNode[] =>
  (node.tagName === 'template' && node.content
    ? node.content.childNodes
    : node.childNodes) ?? [];

const getAttribute = (node: HtmlNode, name: string): string | undefined =>
  node.attrs?.find((attribute) => attribute.name === name)?.value;

const collectNodeText = (node: HtmlNode): string =>
  node.nodeName === '#text'
    ? node.value ?? ''
    : getChildNodes(node).map(collectNodeText).join('');

const pushBoundary = (tokens: RenderToken[]): void => {
  if (tokens.at(-1) !== STRUCTURAL_BOUNDARY) {
    tokens.push(STRUCTURAL_BOUNDARY);
  }
};

const escapeDialectText = (value: string, style: RenderStyle): string => {
  if (style === 'slack-mrkdwn') {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
  return value.replace(/([\\`*_[\]{}()#+\-.!|~])/g, '\\$1');
};

const escapeLinkDestination = (value: string, style: RenderStyle): string =>
  style === 'slack-mrkdwn'
    ? value
        .replace(
          /[|<>]/g,
          (character) =>
            `%${character.charCodeAt(0).toString(16).toUpperCase()}`
        )
        .replace(/&/g, '&amp;')
    : value
        .replace(/\\/g, '\\\\')
        .replace(/[()]/g, '\\$&')
        .replace(/[<>\s]/g, (character) => encodeURIComponent(character));

const ALLOWED_GENERATED_LINK_PROTOCOLS = new Set([
  'http:',
  'https:',
  'mailto:',
]);

const normalizeGeneratedLinkHref = (value: string): string | undefined => {
  const normalized = value.trim().replace(/[\u0000-\u001f\u007f]/g, '');
  try {
    return ALLOWED_GENERATED_LINK_PROTOCOLS.has(new URL(normalized).protocol)
      ? normalized
      : undefined;
  } catch {
    return undefined;
  }
};

const renderInline = (
  node: HtmlNode,
  style: RenderStyle,
  convertMentionFunction?: (idOrHandle: string, name: string) => string
): string => {
  const tokens: RenderToken[] = [];
  renderNode(node, tokens, style, convertMentionFunction, false);
  return joinTokens(tokens);
};

const renderChildren = (
  node: HtmlNode,
  tokens: RenderToken[],
  style: RenderStyle,
  convertMentionFunction: NormalizePlatformFieldsInput['convertMentionFunction'],
  inListItem: boolean
): void => {
  for (const child of getChildNodes(node)) {
    renderNode(child, tokens, style, convertMentionFunction, inListItem);
  }
};

const renderList = (
  node: HtmlNode,
  tokens: RenderToken[],
  style: RenderStyle,
  convertMentionFunction: NormalizePlatformFieldsInput['convertMentionFunction'],
  ordered: boolean
): void => {
  pushBoundary(tokens);
  const start = Number.parseInt(getAttribute(node, 'start') ?? '', 10);
  let itemNumber = ordered && Number.isInteger(start) ? start - 1 : 0;
  for (const child of getChildNodes(node)) {
    if (child.nodeName === '#text' && !/\S/.test(child.value ?? '')) {
      continue;
    }
    if (child.tagName !== 'li') {
      renderNode(child, tokens, style, convertMentionFunction, false);
      continue;
    }
    itemNumber += 1;
    pushBoundary(tokens);
    tokens.push(ordered ? `${itemNumber}. ` : '- ');
    renderChildren(child, tokens, style, convertMentionFunction, true);
    pushBoundary(tokens);
  }
  pushBoundary(tokens);
};

const renderNode = (
  node: HtmlNode,
  tokens: RenderToken[],
  style: RenderStyle,
  convertMentionFunction: NormalizePlatformFieldsInput['convertMentionFunction'],
  inListItem: boolean
): void => {
  if (node.nodeName === '#text') {
    tokens.push(escapeDialectText(node.value ?? '', style));
    return;
  }

  const tagName = node.tagName;
  if (!tagName) {
    renderChildren(node, tokens, style, convertMentionFunction, inListItem);
    return;
  }

  const mentionId =
    tagName === 'span' ? getAttribute(node, 'data-mention-id') : undefined;
  if (mentionId !== undefined && convertMentionFunction) {
    tokens.push(convertMentionFunction(mentionId, collectNodeText(node)));
    return;
  }

  if (tagName === 'br') {
    tokens.push('\n');
    return;
  }
  if (tagName === 'ul' || tagName === 'ol') {
    renderList(node, tokens, style, convertMentionFunction, tagName === 'ol');
    return;
  }
  if (tagName === 'li') {
    pushBoundary(tokens);
    tokens.push('- ');
    renderChildren(node, tokens, style, convertMentionFunction, true);
    pushBoundary(tokens);
    return;
  }
  if (tagName === 'p') {
    if (!inListItem) {
      pushBoundary(tokens);
    }
    renderChildren(node, tokens, style, convertMentionFunction, inListItem);
    pushBoundary(tokens);
    return;
  }
  if (/^h[1-6]$/.test(tagName)) {
    pushBoundary(tokens);
    if (style === 'markdown') {
      tokens.push(`${'#'.repeat(Number(tagName[1]))} `);
    }
    renderChildren(node, tokens, style, convertMentionFunction, inListItem);
    pushBoundary(tokens);
    return;
  }

  const inner = getChildNodes(node)
    .map((child) => renderInline(child, style, convertMentionFunction))
    .join('');
  if (tagName === 'strong' || tagName === 'b') {
    const marker = style === 'slack-mrkdwn' ? '*' : '**';
    tokens.push(`${marker}${inner}${marker}`);
    return;
  }
  if (tagName === 'em' || tagName === 'i') {
    tokens.push(
      `${style === 'slack-mrkdwn' ? '_' : '*'}${inner}${
        style === 'slack-mrkdwn' ? '_' : '*'
      }`
    );
    return;
  }
  if (tagName === 's' || tagName === 'strike' || tagName === 'del') {
    const marker = style === 'slack-mrkdwn' ? '~' : '~~';
    tokens.push(`${marker}${inner}${marker}`);
    return;
  }
  if (tagName === 'u') {
    tokens.push(style === 'markdown' ? `__${inner}__` : inner);
    return;
  }
  if (tagName === 'a') {
    const rawHref = getAttribute(node, 'href');
    const href = rawHref ? normalizeGeneratedLinkHref(rawHref) : undefined;
    if (!href) {
      tokens.push(inner);
    } else if (style === 'slack-mrkdwn') {
      const destination = escapeLinkDestination(href, style);
      tokens.push(
        inner === href ? `<${destination}>` : `<${destination}|${inner}>`
      );
    } else {
      tokens.push(`[${inner}](${escapeLinkDestination(href, style)})`);
    }
    return;
  }

  tokens.push(inner);
};

const joinTokens = (tokens: RenderToken[]): string => {
  const normalized = [...tokens];
  const firstContent = normalized.findIndex(
    (token) => token === STRUCTURAL_BOUNDARY || /\S/.test(token as string)
  );
  if (normalized[firstContent] === STRUCTURAL_BOUNDARY) {
    normalized.splice(firstContent, 1);
  }

  let lastContent = normalized.length - 1;
  while (
    lastContent >= 0 &&
    normalized[lastContent] !== STRUCTURAL_BOUNDARY &&
    !/\S/.test(normalized[lastContent] as string)
  ) {
    lastContent -= 1;
  }
  if (normalized[lastContent] === STRUCTURAL_BOUNDARY) {
    normalized.splice(lastContent, 1);
  }

  return normalized
    .map((token) => (token === STRUCTURAL_BOUNDARY ? '\n' : token))
    .join('');
};

const renderMarkupDialect = (
  canonicalHtml: string,
  style: RenderStyle,
  convertMentionFunction?: NormalizePlatformFieldsInput['convertMentionFunction']
): string => {
  if (!/<\/?[a-z][\s\S]*>/i.test(canonicalHtml)) {
    return escapeDialectText(canonicalHtml, style);
  }
  const fragment = parseFragment(canonicalHtml) as unknown as HtmlNode;
  const tokens: RenderToken[] = [];
  renderChildren(fragment, tokens, style, convertMentionFunction, false);
  return joinTokens(tokens);
};

const comparableAddress = (value: string) =>
  value
    .trim()
    .replace(/&amp;/gi, '&')
    .replace(/^(https?:\/\/|mailto:|tel:)/i, '')
    .replace(/^www\./i, '')
    .replace(/\/$/, '')
    .toLowerCase();

// "text — address" for plain-text fields with plainLinks: 'text-and-url';
// the address alone when the link text already is it (or is empty)
const writeLinkTextAndUrl = (html: string): string =>
  html.replace(
    /<a\b[^>]*?\shref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi,
    (_match, href: string, inner: string) => {
      const text = inner.replace(/<[^>]*>/g, '');
      return !text.trim() || comparableAddress(text) === comparableAddress(href)
        ? href
        : `${inner} — ${href}`;
    }
  );

const normalizePlain = (
  canonicalHtml: string,
  convertMentionFunction?: NormalizePlatformFieldsInput['convertMentionFunction'],
  unicodeFallback = true,
  plainLinks: TextFieldCapability['plainLinks'] = 'url',
  unicodeBold: TextFieldCapability['unicodeBold'] = 'all'
): string => {
  if (!/<\/?[a-z][\s\S]*>/i.test(canonicalHtml)) {
    return canonicalHtml;
  }
  const html =
    unicodeFallback && unicodeBold === 'outside-links'
      ? writeUnicodeBoldOutsideLinks(canonicalHtml)
      : canonicalHtml;
  const structured = convertHtmlStructureToText(
    plainLinks === 'text-and-url' ? writeLinkTextAndUrl(html) : html
  );
  if (!unicodeFallback) {
    return stripHtmlValidation(
      'none',
      convertMention(structured, convertMentionFunction)
    );
  }
  return stripHtmlValidation(
    'normal',
    `<p>${structured}</p>`,
    true,
    false,
    false,
    convertMentionFunction
  );
};

const normalizeHtml = (
  canonicalHtml: string,
  capability: ResolvedPlatformCapabilityV2,
  convertMentionFunction?: NormalizePlatformFieldsInput['convertMentionFunction'],
  field?: TextFieldCapability
): string => {
  if (
    capability.profileIdentifier === 'telegram' ||
    capability.profileIdentifier === 'max'
  ) {
    const boldIsNative = field?.formatting.bold === 'native';
    const headingsAreNative = field?.formatting.headings === 'native';
    return normalizeVerifiedHtml(
      canonicalHtml,
      capability.profileIdentifier,
      convertMentionFunction,
      boldIsNative && !headingsAreNative
    ).normalized;
  }
  if (!/<\/?[a-z][\s\S]*>/i.test(canonicalHtml)) {
    return canonicalHtml;
  }
  return stripHtmlValidation(
    'html',
    canonicalHtml,
    false,
    false,
    false,
    convertMentionFunction,
    field?.inlineImages
  );
};

type FacetRange = HttpUrlRange & { uri: string };

const byteLengthUpTo = (value: string, index: number): number =>
  new TextEncoder().encode(value.slice(0, index)).length;

const collectAnchorFacetRanges = (
  canonicalHtml: string,
  value: string,
  convertMentionFunction?: NormalizePlatformFieldsInput['convertMentionFunction']
): FacetRange[] => {
  if (!/<\/?[a-z][\s\S]*>/i.test(canonicalHtml)) {
    return [];
  }
  const fragment = parseFragment(canonicalHtml) as unknown as HtmlNode;
  const ranges: FacetRange[] = [];
  let cursor = 0;
  const visit = (node: HtmlNode, insideEmittedAnchor: boolean): void => {
    if (node.nodeName === '#text') {
      cursor += node.value?.length ?? 0;
      return;
    }
    const tagName = node.tagName;
    const mentionId =
      tagName === 'span' ? getAttribute(node, 'data-mention-id') : undefined;
    if (mentionId !== undefined && convertMentionFunction) {
      cursor += convertMentionFunction(mentionId, collectNodeText(node)).length;
      return;
    }
    if (tagName === 'a' && !insideEmittedAnchor) {
      const href = getAttribute(node, 'href');
      const uri = href ? normalizeGeneratedLinkHref(href) : undefined;
      const label = collectNodeText(node);
      if (uri && label.trim()) {
        let range: { start: number; end: number } | undefined;
        if (value.startsWith(label, cursor)) {
          range = { start: cursor, end: cursor + label.length };
        } else {
          const start = value.indexOf(label, cursor);
          if (start >= 0) {
            range = { start, end: start + label.length };
          }
        }
        if (range) {
          ranges.push({ ...range, uri });
          getChildNodes(node).forEach((child) => visit(child, true));
          cursor = range.end;
          return;
        }
      }
    }
    getChildNodes(node).forEach((child) => visit(child, insideEmittedAnchor));
  };
  visit(fragment, false);
  return ranges;
};

const buildLinkFacets = (
  canonicalHtml: string,
  value: string,
  convertMentionFunction?: NormalizePlatformFieldsInput['convertMentionFunction']
): readonly unknown[] | undefined => {
  const anchorRanges = collectAnchorFacetRanges(
    canonicalHtml,
    value,
    convertMentionFunction
  );
  const ranges = [
    ...anchorRanges,
    ...getHttpUrlRanges(value)
      .filter(
        (range) =>
          !anchorRanges.some(
            (anchor) => range.start < anchor.end && range.end > anchor.start
          )
      )
      .map((range) => ({
        ...range,
        uri: value.slice(range.start, range.end),
      })),
  ].sort((left, right) => left.start - right.start);
  if (!ranges.length) {
    return undefined;
  }
  return ranges.map((range) => ({
    index: {
      byteStart: byteLengthUpTo(value, range.start),
      byteEnd: byteLengthUpTo(value, range.end),
    },
    features: [
      {
        $type: 'app.bsky.richtext.facet#link',
        uri: range.uri,
      },
    ],
  }));
};

const LINKEDIN_BLANK_LINE_SPACER = '⠀';

const protectBlankLinesForLinkedIn = (value: string): string =>
  value.replace(/\n\n/g, `\n${LINKEDIN_BLANK_LINE_SPACER}\n`);

const normalizeCanonicalField = (
  canonicalHtml: string,
  field: TextFieldCapability,
  capability: ResolvedPlatformCapabilityV2,
  convertMentionFunction?: NormalizePlatformFieldsInput['convertMentionFunction'],
  media?: ReadonlyArray<TelegramRichMedia>
): NormalizedPlatformField => {
  switch (field.dialect) {
    case 'html':
      return {
        value: normalizeHtml(
          canonicalHtml,
          capability,
          convertMentionFunction,
          field
        ),
      };
    case 'telegram-rich-html':
      return {
        value: renderTelegramRichHtml(
          canonicalHtml,
          media,
          convertMentionFunction
        ),
      };
    case 'markdown':
    case 'discord-markdown':
      return {
        value: renderMarkupDialect(
          canonicalHtml,
          'markdown',
          convertMentionFunction
        ),
      };
    case 'slack-mrkdwn':
      return {
        value: renderMarkupDialect(
          canonicalHtml,
          'slack-mrkdwn',
          convertMentionFunction
        ),
      };
    case 'bluesky-facets': {
      const value = normalizePlain(
        canonicalHtml,
        convertMentionFunction,
        field.formatting.bold === 'unicode' ||
          field.formatting.underline === 'unicode'
      );
      return {
        value,
        facets: buildLinkFacets(canonicalHtml, value, convertMentionFunction),
      };
    }
    case 'plain': {
      let value = normalizePlain(
        canonicalHtml,
        convertMentionFunction,
        field.formatting.bold === 'unicode' ||
          field.formatting.underline === 'unicode',
        field.plainLinks,
        field.unicodeBold
      );
      if (capability.profileIdentifier === 'linkedin') {
        value = protectBlankLinesForLinkedIn(value);
      }
      return { value };
    }
  }
};

const visibleBoundaryTags = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
]);

const collectVisibleText = (root: HtmlNode) => {
  const textNodes: TextNodeRange[] = [];
  let visibleText = '';
  let pendingBoundary = false;

  const markBoundary = () => {
    if (visibleText.length > 0 && !visibleText.endsWith('\n')) {
      pendingBoundary = true;
    }
  };

  const visit = (node: HtmlNode) => {
    if (node.nodeName === '#text') {
      const value = node.value ?? '';
      if (pendingBoundary && !/\S/.test(value)) {
        return;
      }
      if (pendingBoundary) {
        if (!/^\r?\n/.test(value)) {
          visibleText += '\n';
        }
        pendingBoundary = false;
      }
      const start = visibleText.length;
      visibleText += value;
      textNodes.push({ node, start, end: start + value.length });
      return;
    }

    if (node.tagName === 'br') {
      markBoundary();
      return;
    }
    const introducesBoundary =
      node.tagName !== undefined && visibleBoundaryTags.has(node.tagName);
    if (introducesBoundary) {
      markBoundary();
    }
    getChildNodes(node).forEach(visit);
    if (introducesBoundary) {
      markBoundary();
    }
  };
  visit(root);
  return { textNodes, visibleText };
};

const expandRemovalRanges = (
  text: string,
  ranges: HttpUrlRange[]
): HttpUrlRange[] => {
  const clusters = ranges.reduce<HttpUrlRange[]>((grouped, range) => {
    const previous = grouped.at(-1);
    if (previous && /^[ \t]*$/.test(text.slice(previous.end, range.start))) {
      previous.end = range.end;
    } else {
      grouped.push({ ...range });
    }
    return grouped;
  }, []);

  const expanded = clusters.map((range) => {
    let horizontalStart = range.start;
    let horizontalEnd = range.end;
    while (horizontalStart > 0 && /[ \t]/.test(text[horizontalStart - 1])) {
      horizontalStart -= 1;
    }
    while (horizontalEnd < text.length && /[ \t]/.test(text[horizontalEnd])) {
      horizontalEnd += 1;
    }
    if (horizontalStart === 0 || horizontalEnd === text.length) {
      return { start: horizontalStart, end: horizontalEnd };
    }
    if (/\r|\n/.test(text[horizontalEnd])) {
      return { start: horizontalStart, end: horizontalEnd };
    }
    if (horizontalStart < range.start) {
      return { start: horizontalStart + 1, end: horizontalEnd };
    }
    if (horizontalEnd > range.end) {
      return { start: range.start, end: horizontalEnd - 1 };
    }
    return range;
  });

  return expanded.reduce<HttpUrlRange[]>((merged, range) => {
    const previous = merged.at(-1);
    if (!previous || range.start > previous.end) {
      merged.push({ ...range });
    } else {
      previous.end = Math.max(previous.end, range.end);
    }
    return merged;
  }, []);
};

const removeRangesFromTextNode = (
  textNode: TextNodeRange,
  ranges: HttpUrlRange[]
): boolean => {
  const value = textNode.node.value ?? '';
  let cursor = 0;
  let stripped = '';
  let affected = false;
  for (const range of ranges) {
    const removalStart = Math.max(range.start, textNode.start);
    const removalEnd = Math.min(range.end, textNode.end);
    if (removalStart >= removalEnd) {
      continue;
    }
    affected = true;
    const localStart = removalStart - textNode.start;
    const localEnd = removalEnd - textNode.start;
    stripped += value.slice(cursor, localStart);
    cursor = localEnd;
  }
  if (affected) {
    textNode.node.value = stripped + value.slice(cursor);
  }
  return affected;
};

const stripVisibleRawUrls = (value: string): string => {
  if (!/<\/?[a-z][\s\S]*>/i.test(value)) {
    return getHttpUrlRanges(value).length ? stripLinks(value) : value;
  }

  const parsedFragment = parseFragment(value);
  const fragment = parsedFragment as unknown as HtmlNode;
  const { textNodes, visibleText } = collectVisibleText(fragment);
  const ranges = getHttpUrlRanges(visibleText);
  if (!ranges.length) {
    return value;
  }
  const removalRanges = expandRemovalRanges(visibleText, ranges);
  const affectedTextNodes = new Set(
    textNodes
      .filter((textNode) => removeRangesFromTextNode(textNode, removalRanges))
      .map(({ node }) => node)
  );

  const affectedBranches = new Map<HtmlNode, boolean>();
  const emptyInlineTags = new Set(['a', 'strong', 'b', 'u', 'em', 'i']);
  const pruneEmptyInlineFormatting = (node: HtmlNode): boolean => {
    let affected = affectedTextNodes.has(node);
    getChildNodes(node).forEach((child) => {
      affected = pruneEmptyInlineFormatting(child) || affected;
    });
    affectedBranches.set(node, affected);
    if (node.childNodes) {
      node.childNodes = node.childNodes.filter(
        (child) =>
          !child.tagName ||
          !emptyInlineTags.has(child.tagName) ||
          !affectedBranches.get(child) ||
          collectVisibleText(child).visibleText.trim().length > 0
      );
    }
    return affected;
  };
  pruneEmptyInlineFormatting(fragment);

  const surviving = collectVisibleText(fragment);
  if (!surviving.visibleText.trim()) {
    surviving.textNodes.forEach(({ node }) => {
      node.value = '';
    });
  }
  return serialize(parsedFragment);
};

// What a platform turns into a link by itself: [id1|Name], web addresses,
// emails, bare domains, hashtags (#tag@community included) and @mentions.
const LINKED_TOKENS =
  /\[[^[\]|\s]+\|[^\]]*\]|https?:\/\/\S+|(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?<![\w-])(?:[\w-]+\.)+[a-z]{2,}(?:[/?#:]\S*)?|#[\p{L}\p{N}_]+(?:@[\w.]+)?|@[\w.-]+/giu;

// Bold as unicode letters, written into the text before the tags are dropped.
// Tokens are searched in the whole visible text: bold may cover only a part.
const writeUnicodeBoldOutsideLinks = (html: string): string => {
  if (!/<(?:strong|b)\b/i.test(html)) {
    return html;
  }
  const parsedFragment = parseFragment(html);
  const fragment = parsedFragment as unknown as HtmlNode;
  const { textNodes, visibleText } = collectVisibleText(fragment);
  const tokens = Array.from(visibleText.matchAll(LINKED_TOKENS)).map(
    (match) => ({ start: match.index, end: match.index + match[0].length })
  );

  const boldTextNodes = new Set<HtmlNode>();
  const unwrapBold = (
    node: HtmlNode,
    insideBold: boolean,
    insideLink: boolean
  ): HtmlNode[] => {
    if (node.nodeName === '#text') {
      if (insideBold && !insideLink) {
        boldTextNodes.add(node);
      }
      return [node];
    }
    const isBoldTag = node.tagName === 'strong' || node.tagName === 'b';
    const isLink =
      insideLink ||
      (node.tagName === 'a' && !!getAttribute(node, 'href')) ||
      getAttribute(node, 'data-mention-id') !== undefined;
    const children = getChildNodes(node).flatMap((child) =>
      unwrapBold(child, insideBold || isBoldTag, isLink)
    );
    if (isBoldTag) {
      return children;
    }
    if (node.childNodes) {
      node.childNodes = children;
    }
    return [node];
  };
  unwrapBold(fragment, false, false);

  for (const { node, start, end } of textNodes) {
    if (!boldTextNodes.has(node)) {
      continue;
    }
    let cursor = start;
    let value = '';
    for (const token of tokens) {
      const from = Math.max(token.start, start);
      const to = Math.min(token.end, end);
      if (from < to) {
        value +=
          toUnicodeBold(visibleText.slice(cursor, from)) +
          visibleText.slice(from, to);
        cursor = to;
      }
    }
    node.value = value + toUnicodeBold(visibleText.slice(cursor, end));
  }
  return serialize(parsedFragment);
};

const providerSettingValue = (
  settings: Readonly<Record<string, unknown>>,
  field: TextFieldCapability
): string => {
  const value = settings[field.key];
  return typeof value === 'string' ? value : '';
};

export const normalizePlatformFields = ({
  canonicalHtml,
  settings,
  capability,
  media,
  convertMentionFunction,
}: NormalizePlatformFieldsInput): Readonly<
  Record<string, NormalizedPlatformField>
> =>
  Object.fromEntries(
    capability.fields.map((field) => {
      const entry = (() => {
        if (field.source === 'provider-setting') {
          const setting = providerSettingValue(settings, field);
          const value = capability.delivery.stripRawUrls
            ? stripVisibleRawUrls(setting)
            : setting;
          return { value };
        }
        const effectiveCanonicalHtml = capability.delivery.stripRawUrls
          ? stripVisibleRawUrls(canonicalHtml)
          : canonicalHtml;
        return normalizeCanonicalField(
          effectiveCanonicalHtml,
          field,
          capability,
          convertMentionFunction,
          field.dialect === 'telegram-rich-html' ? media : undefined
        );
      })();
      return [field.key, entry];
    })
  );

export const normalizedFieldMeasurementValue = (
  value: string,
  field: TextFieldCapability
): string => {
  if (field.dialect === 'telegram-rich-html') {
    return telegramRichMeasurementValue(value);
  }
  if (field.dialect !== 'html') {
    return value;
  }
  return collectVisibleText(parseFragment(value) as unknown as HtmlNode)
    .visibleText;
};

// The value a field's limit is checked on (see ContentLimit.measuredOn).
export const normalizedFieldLimitValue = (
  value: string,
  field: TextFieldCapability
): string =>
  field.limit?.measuredOn === 'max-message-html'
    ? toMaxMessageHtml(value)
    : normalizedFieldMeasurementValue(value, field);

// The text a provider hands to its platform for a normalized field: MAX
// re-tags the message, Telegram falls back from a rich message to its classic
// HTML when an attachment cannot be a part of the rich message.
export const publishedFieldValue = (
  value: string,
  field: TextFieldCapability,
  media: ReadonlyArray<TelegramRichMedia> = []
): string => {
  if (field.limit?.measuredOn === 'max-message-html') {
    return toMaxMessageHtml(value);
  }
  if (
    field.dialect === 'telegram-rich-html' &&
    !telegramRichMediaEligible(media)
  ) {
    return normalizeVerifiedHtml(value, 'telegram').normalized;
  }
  return value;
};

// The messages a published value goes out as when the provider splits a text
// over the limit; undefined when it does not split or a part still does not fit.
export const splitFieldValue = (
  value: string,
  field: TextFieldCapability
): string[] | undefined => {
  if (field.limit?.measuredOn !== 'max-message-html') {
    return undefined;
  }
  const { max } = field.limit;
  const messages = splitMaxMessageHtml(toMaxMessageHtml(value), max);
  return messages.every((message) => message.length <= max)
    ? messages
    : undefined;
};

export const containsVisibleRawUrl = (value: string): boolean => {
  const visibleText = /<\/?[a-z][\s\S]*>/i.test(value)
    ? collectVisibleText(parseFragment(value) as unknown as HtmlNode)
        .visibleText
    : value;
  return getHttpUrlRanges(visibleText).length > 0;
};
