import { parseFragment, serialize } from 'parse5';
import { convertHtmlStructureToText } from './html.structure';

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
  parentNode?: HtmlNode;
};

export type VerifiedHtmlPlatform = 'telegram' | 'max';

export type VerifiedHtmlNormalization = {
  normalized: string;
  visibleText: string;
};

const structuralTags = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'br',
]);

const collectText = (node: HtmlNode): string => {
  if (node.nodeName === '#text') {
    return node.value || '';
  }
  return getChildNodes(node).map(collectText).join('');
};

const getChildContainer = (node: HtmlNode): HtmlNode =>
  node.tagName === 'template' && node.content ? node.content : node;

const getChildNodes = (node: HtmlNode): HtmlNode[] =>
  getChildContainer(node).childNodes || [];

const normalizedInlineTag = (
  platform: VerifiedHtmlPlatform,
  tagName: string
): string | undefined => {
  if (platform === 'max') {
    switch (tagName) {
      case 'strong':
      case 'u':
      case 'i':
      case 's':
      case 'a':
        return tagName;
      case 'em':
        return 'i';
      case 'strike':
      case 'del':
        return 's';
      default:
        return undefined;
    }
  }
  switch (tagName) {
    case 'b':
    case 'u':
    case 'i':
    case 's':
    case 'a':
      return tagName;
    case 'strong':
      return 'b';
    case 'em':
      return 'i';
    case 'strike':
    case 'del':
      return 's';
    default:
      return undefined;
  }
};

const TELEGRAM_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

const normalizeTelegramLink = (value: string): string | undefined => {
  const trimmed = value.trim();
  try {
    return TELEGRAM_LINK_PROTOCOLS.has(new URL(trimmed).protocol)
      ? trimmed
      : undefined;
  } catch {
    return undefined;
  }
};

const normalizeTree = (
  parent: HtmlNode,
  platform: VerifiedHtmlPlatform,
  convertMentionFunction?: (idOrHandle: string, name: string) => string,
  degradeHeadingsToBold = false
): void => {
  const childContainer = getChildContainer(parent);
  const normalizedChildren: HtmlNode[] = [];
  const headingBoldTag = platform === 'telegram' ? 'b' : 'strong';

  for (const child of getChildNodes(parent)) {
    if (child.nodeName === '#text') {
      normalizedChildren.push(child);
      continue;
    }
    if (!child.tagName) {
      continue;
    }

    const mentionId = child.attrs?.find(
      ({ name }) => name === 'data-mention-id'
    )?.value;
    if (
      child.tagName === 'span' &&
      mentionId !== undefined &&
      convertMentionFunction
    ) {
      normalizedChildren.push({
        nodeName: '#text',
        value: convertMentionFunction(mentionId, collectText(child)),
      });
      continue;
    }

    normalizeTree(
      child,
      platform,
      convertMentionFunction,
      degradeHeadingsToBold
    );
    if (
      degradeHeadingsToBold &&
      /^h[1-6]$/.test(child.tagName) &&
      getChildNodes(child).length
    ) {
      normalizedChildren.push({
        nodeName: headingBoldTag,
        tagName: headingBoldTag,
        attrs: [],
        childNodes: getChildNodes(child),
      });
      continue;
    }
    const inlineTag = normalizedInlineTag(platform, child.tagName);
    if (inlineTag) {
      if (platform === 'telegram' && inlineTag === 'a') {
        const href = child.attrs?.find(({ name }) => name === 'href')?.value;
        const normalizedHref = href ? normalizeTelegramLink(href) : undefined;
        if (!normalizedHref) {
          normalizedChildren.push(...getChildNodes(child));
          continue;
        }
        child.attrs = [{ name: 'href', value: normalizedHref }];
      }
      child.nodeName = inlineTag;
      child.tagName = inlineTag;
      normalizedChildren.push(child);
      continue;
    }
    if (structuralTags.has(child.tagName)) {
      normalizedChildren.push(child);
      continue;
    }
    normalizedChildren.push(...getChildNodes(child));
  }

  normalizedChildren.forEach((child) => {
    child.parentNode = childContainer;
  });
  childContainer.childNodes = normalizedChildren;
};

type VisibleToken =
  | { type: 'text'; value: string }
  | { type: 'tag'; tagName: string; closing: boolean }
  | { type: 'inline-boundary' };

const isWhitespaceText = (
  token: VisibleToken | undefined
): token is Extract<VisibleToken, { type: 'text' }> =>
  token?.type === 'text' && !/\S/.test(token.value);

const collectVisibleTokens = (node: HtmlNode, tokens: VisibleToken[]): void => {
  for (const child of getChildNodes(node)) {
    if (child.nodeName === '#text') {
      tokens.push({ type: 'text', value: child.value || '' });
      continue;
    }
    if (!child.tagName) {
      continue;
    }
    if (structuralTags.has(child.tagName)) {
      tokens.push({ type: 'tag', tagName: child.tagName, closing: false });
    } else {
      tokens.push({ type: 'inline-boundary' });
    }
    collectVisibleTokens(child, tokens);
    if (structuralTags.has(child.tagName) && child.tagName !== 'br') {
      tokens.push({ type: 'tag', tagName: child.tagName, closing: true });
    } else if (!structuralTags.has(child.tagName)) {
      tokens.push({ type: 'inline-boundary' });
    }
  }
};

const removeListParagraphWrappers = (tokens: VisibleToken[]) => {
  const withoutOpenWrappers: VisibleToken[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    withoutOpenWrappers.push(token);
    if (token.type !== 'tag' || token.tagName !== 'li' || token.closing) {
      continue;
    }

    let nextIndex = index + 1;
    while (isWhitespaceText(tokens[nextIndex])) {
      nextIndex += 1;
    }
    const nextToken = tokens[nextIndex];
    if (
      nextToken?.type === 'tag' &&
      nextToken.tagName === 'p' &&
      !nextToken.closing
    ) {
      index = nextIndex;
    }
  }

  const normalized: VisibleToken[] = [];
  for (let index = 0; index < withoutOpenWrappers.length; index += 1) {
    const token = withoutOpenWrappers[index];
    if (token.type === 'tag' && token.tagName === 'p' && token.closing) {
      let nextIndex = index + 1;
      while (isWhitespaceText(withoutOpenWrappers[nextIndex])) {
        nextIndex += 1;
      }
      const nextToken = withoutOpenWrappers[nextIndex];
      if (
        nextToken?.type === 'tag' &&
        nextToken.tagName === 'li' &&
        nextToken.closing
      ) {
        index = nextIndex - 1;
        continue;
      }
    }
    normalized.push(token);
  }
  return normalized;
};

const STRUCTURAL_BOUNDARY = Symbol('structural-boundary');
const ITEM_BOUNDARY = Symbol('item-boundary');
const INLINE_BOUNDARY = Symbol('inline-boundary');

const collectVisibleText = (node: HtmlNode): string => {
  const rawTokens: VisibleToken[] = [];
  collectVisibleTokens(node, rawTokens);
  const parts: Array<
    | string
    | typeof STRUCTURAL_BOUNDARY
    | typeof ITEM_BOUNDARY
    | typeof INLINE_BOUNDARY
  > = [];

  for (const token of removeListParagraphWrappers(rawTokens)) {
    if (token.type === 'text') {
      parts.push(token.value);
      continue;
    }
    if (token.type === 'inline-boundary') {
      parts.push(INLINE_BOUNDARY);
      continue;
    }
    if (token.tagName === 'br') {
      parts.push('\n');
      continue;
    }
    if (token.tagName === 'li') {
      parts.push(ITEM_BOUNDARY);
      if (!token.closing) {
        parts.push('- ');
      }
      continue;
    }
    parts.push(STRUCTURAL_BOUNDARY);
  }

  while (
    parts.length &&
    (parts[0] === STRUCTURAL_BOUNDARY || parts[0] === ITEM_BOUNDARY)
  ) {
    parts.shift();
  }

  const isBoundaryPart = (part: unknown): boolean =>
    part === STRUCTURAL_BOUNDARY || part === ITEM_BOUNDARY;

  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (typeof part !== 'string') {
      continue;
    }
    const prevIsBoundary = index > 0 && isBoundaryPart(parts[index - 1]);
    const nextIsBoundary =
      index < parts.length - 1 && isBoundaryPart(parts[index + 1]);
    if (!/\S/.test(part) && part.includes('\n')) {
      const contentFollows = parts
        .slice(index + 1)
        .some((later) => typeof later === 'string' && /\S/.test(later));
      if (nextIsBoundary || (prevIsBoundary && contentFollows)) {
        parts.splice(index, 1);
        index -= 1;
        continue;
      }
    } else {
      if (nextIsBoundary) {
        parts[index] = part.replace(/\n+$/, '');
      }
      if (prevIsBoundary) {
        parts[index] = part.replace(/^\n+/, '');
      }
    }
  }

  let trailingText = '';
  while (parts.length) {
    const last = parts.at(-1);
    if (last === STRUCTURAL_BOUNDARY || last === ITEM_BOUNDARY) {
      parts.pop();
      continue;
    }
    if (typeof last === 'string' && !/\S/.test(last)) {
      trailingText = last + trailingText;
      parts.pop();
      continue;
    }
    break;
  }

  let result = '';
  let index = 0;
  while (index < parts.length) {
    const part = parts[index];
    if (part === STRUCTURAL_BOUNDARY || part === ITEM_BOUNDARY) {
      let paragraphBreak = false;
      while (
        index < parts.length &&
        (parts[index] === STRUCTURAL_BOUNDARY || parts[index] === ITEM_BOUNDARY)
      ) {
        if (parts[index] === STRUCTURAL_BOUNDARY) {
          paragraphBreak = true;
        }
        index += 1;
      }
      result += paragraphBreak ? '\n\n' : '\n';
      continue;
    }
    result += part === INLINE_BOUNDARY ? '' : (part as string);
    index += 1;
  }
  return result + trailingText;
};

export const normalizeVerifiedHtml = (
  value: string,
  platform: VerifiedHtmlPlatform,
  convertMentionFunction?: (idOrHandle: string, name: string) => string,
  degradeHeadingsToBold = false
): VerifiedHtmlNormalization => {
  const parsedFragment = parseFragment(value);
  const fragment = parsedFragment as unknown as HtmlNode;

  normalizeTree(
    fragment,
    platform,
    convertMentionFunction,
    degradeHeadingsToBold
  );
  const normalized = convertHtmlStructureToText(
    serialize(parsedFragment).replace(/&nbsp;/g, '&#160;')
  );
  return {
    normalized,
    visibleText: collectVisibleText(fragment),
  };
};
