import DOMPurify from 'isomorphic-dompurify';
import { parse, parseFragment, serialize } from 'parse5';
import type { Node } from 'parse5';

const ALLOWED_TAGS = [
  'p',
  'br',
  'b',
  'strong',
  'em',
  'i',
  's',
  'strike',
  'del',
  'u',
  'a',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'span',
  'mark',
  'img',
];

const ALLOWED_DATA_ATTR = [
  'data-mention-id',
  'data-mention-label',
  'data-tooltip-id',
  'data-tooltip-content',
];

const ALLOWED_ATTR = [
  'dir',
  'href',
  'target',
  'rel',
  'class',
  'src',
  'alt',
  ...ALLOWED_DATA_ATTR,
];

const ALLOWED_CLASS_TOKENS = new Set([
  'font-bold',
  'font-[arial]',
  'text-[#ae8afc]',
  'bg-red-500',
]);

const restrictClassTokens = (html: string): string => {
  const fragment = parseFragment(html);
  const visit = (node: Node): void => {
    if ('attrs' in node) {
      node.attrs = node.attrs.flatMap((attribute) => {
        if (attribute.name !== 'class') {
          return [attribute];
        }

        const className = attribute.value
          .split(/\s+/)
          .filter((token) => ALLOWED_CLASS_TOKENS.has(token))
          .join(' ');

        return className ? [{ ...attribute, value: className }] : [];
      });
    }

    if ('childNodes' in node) {
      node.childNodes.forEach(visit);
    }
  };

  visit(fragment);
  return serialize(fragment);
};

// <img> keeps data: URIs whatever ALLOWED_URI_REGEXP says, so a picture
// that doesn't point to a real file is dropped
DOMPurify.addHook('uponSanitizeElement', (node, data) => {
  if (
    data.tagName === 'img' &&
    !/^https?:\/\//i.test((node as Element).getAttribute('src') || '')
  ) {
    node.parentNode?.removeChild(node);
  }
});
export const sanitizePostContent = (value: unknown): string => {
  if (typeof value !== 'string' || !value) {
    return '';
  }

  return restrictClassTokens(
    DOMPurify.sanitize(value, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      ADD_URI_SAFE_ATTR: ALLOWED_DATA_ATTR,
      ALLOW_DATA_ATTR: false,
      ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|\/|#)/i,
    })
  );
};

// Nesting deeper than any editor produces. Checked on the parse5 tree with
// an explicit stack before any DOM work: DOMPurify and the recursive walks
// in this file overflow the call stack at a few thousand levels.
export const POST_CONTENT_MAX_DEPTH = 32;

export const postContentDepth = (value: string): number => {
  let max = 0;
  const stack: Array<{ node: Node; depth: number }> = [
    // read the way DOMPurify reads it: as the body of a whole document
    {
      node: parse(`<remove></remove>${value}`, { scriptingEnabled: false }),
      depth: 0,
    },
  ];
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    max = Math.max(max, depth);
    if ('childNodes' in node) {
      for (const child of node.childNodes) {
        stack.push({ node: child, depth: depth + 1 });
      }
    }
    if ('content' in node) {
      stack.push({ node: node.content as Node, depth: depth + 1 });
    }
  }
  // without html and body
  return max - 2;
};

// The phone quick post only has the mobile panel's markup: paragraphs, line
// breaks, bold, italic, http(s) links and lists. Any other tag is dropped
// with its text kept (script/style content goes too), every other attribute
// is dropped.
const QUICK_POST_TAGS = ['p', 'br', 'strong', 'em', 'a', 'ul', 'ol', 'li'];

export const sanitizeQuickPostContent = (value: string): string =>
  DOMPurify.sanitize(value, {
    ALLOWED_TAGS: QUICK_POST_TAGS,
    ALLOWED_ATTR: ['href'],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
  });

// Takes out the pictures isStored refuses. Content without them comes back as
// the same string, parsing and serialising it would change its spelling.
export const removeForeignImages = (
  value: string,
  isStored: (src: string) => boolean
): { content: string; removed: number } => {
  const fragment = parseFragment(value);
  let removed = 0;
  const stack: Node[] = [fragment];
  while (stack.length) {
    const node = stack.pop()!;
    if (!('childNodes' in node)) {
      continue;
    }
    const kept = node.childNodes.filter(
      (child) =>
        child.nodeName !== 'img' ||
        isStored(
          ('attrs' in child &&
            child.attrs.find(({ name }) => name === 'src')?.value) ||
            ''
        )
    );
    removed += node.childNodes.length - kept.length;
    node.childNodes = kept;
    stack.push(...kept);
  }

  return { content: removed ? serialize(fragment) : value, removed };
};

// The plain text a reviewer sees for a post item: the text nodes of the
// sanitised HTML, in order, entities decoded. This is what anchor offsets
// index into on both the frontend (element.textContent) and the backend.
export const postContentPlainText = (value: unknown): string => {
  const walk = (nodes: any[]): string =>
    nodes
      .map((node) =>
        node.nodeName === '#text' ? node.value : walk(node.childNodes || [])
      )
      .join('');

  return walk(parseFragment(sanitizePostContent(value)).childNodes as any[]);
};
