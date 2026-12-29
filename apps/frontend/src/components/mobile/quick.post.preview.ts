import type { Integrations } from '@gitroom/frontend/components/launches/calendar.context';
import { resolveEditorCapabilityV2 } from '@gitroom/frontend/components/new-launch/platform.editor.capabilities';
import { analyzePlatformContentV2 } from '@gitroom/helpers/utils/platform.content.analysis';
import { measureContent } from '@gitroom/helpers/utils/platform.content.measurement';
import {
  normalizedFieldLimitValue,
  publishedFieldValue,
  splitFieldValue,
} from '@gitroom/helpers/utils/platform.content.normalizers';
import { sanitizeQuickPostContent } from '@gitroom/helpers/utils/sanitize.post.content';
import type { TextFieldCapability } from '@gitroom/helpers/utils/platform.capability.types';
import type { QuickPostMedia } from '@gitroom/frontend/components/mobile/quick.post.request';

export type PreviewChannel = Pick<
  Integrations,
  'id' | 'name' | 'identifier' | 'capabilitiesV2'
>;

/** What the subscriber will see differently from the editor. */
export type PreviewNote =
  | 'bold-plain'
  | 'bold-symbols'
  | 'italic-plain'
  | 'bold-italic-plain'
  | 'link-with-address'
  | 'link-address-only'
  | 'link-text-only'
  | 'raw-urls-removed'
  | 'list-dashes'
  | 'numbers-lost'
  | 'markup-source'
  | 'text-after-media'
  | 'media-rejected';

export type QuickPostPreview = {
  /** Exactly the text the platform receives. */
  value: string;
  /** The messages a text over the limit goes out as, in order. */
  messages?: string[];
  /** The value is markup to render; otherwise it is shown as is. */
  html: boolean;
  notes: PreviewNote[];
  counter?: { measured: number; max: number; exceeded: boolean };
};

// The letters stripHtmlValidation's unicode bold produces (Latin and digits).
const UNICODE_BOLD = /[\u{1D5D4}-\u{1D607}\u{1D7EC}-\u{1D7F5}]/u;

const linkNotes = (
  html: string,
  value: string,
  field: TextFieldCapability
): PreviewNote[] =>
  Array.from(html.matchAll(/<a href="([^"]*)">([\s\S]*?)<\/a>/g)).flatMap(
    ([, href, inner]): PreviewNote[] => {
      if (inner.replace(/<[^>]*>/g, '') === href) {
        return [];
      }
      if (!value.includes(href.replace(/&amp;/g, '&'))) {
        return ['link-text-only'];
      }
      return [
        field.plainLinks === 'text-and-url'
          ? 'link-with-address'
          : 'link-address-only',
      ];
    }
  );

const formattingNotes = (
  html: string,
  value: string,
  field: TextFieldCapability
): PreviewNote[] => {
  const { formatting } = field;
  const notes: PreviewNote[] = [];
  const boldLost = /<strong>/.test(html) && formatting.bold !== 'native';
  const italicLost = /<em>/.test(html) && formatting.italic !== 'native';
  if (boldLost && UNICODE_BOLD.test(value)) {
    notes.push(
      'bold-symbols',
      ...(italicLost ? ['italic-plain' as const] : [])
    );
  } else if (boldLost && italicLost) {
    notes.push('bold-italic-plain');
  } else if (boldLost || italicLost) {
    notes.push(boldLost ? 'bold-plain' : 'italic-plain');
  }
  if (formatting.links !== 'native') {
    notes.push(...linkNotes(html, value, field));
  }
  if (/<ul>/.test(html) && formatting.lists !== 'native') {
    notes.push('list-dashes');
  }
  if (/<ol>/.test(html) && formatting.orderedLists !== 'native') {
    notes.push('numbers-lost');
  }
  return notes;
};

/**
 * The post as one channel will publish it. Runs the steps of the publication
 * on the phone: the /posts/quick sanitizer, the shared platform
 * normalization, then the provider's own last step (publishedFieldValue).
 */
export const quickPostPreview = (
  channel: PreviewChannel,
  draft: { html?: string; media: QuickPostMedia[] }
): QuickPostPreview => {
  const html = sanitizeQuickPostContent(draft.html || '');
  const settings = { __type: channel.identifier };
  // Same rule as the server: mp4 is a video, everything else is an image.
  const media = draft.media.map(({ path }) => ({
    path,
    type: path.split('?')[0].toLowerCase().endsWith('.mp4')
      ? ('video' as const)
      : ('image' as const),
  }));
  const { capability } = resolveEditorCapabilityV2(
    channel.id,
    [{ integration: channel as Integrations, settings }],
    [],
    html,
    media
  ).destinations[0];
  const { fields, diagnostics } = analyzePlatformContentV2({
    canonicalHtml: html,
    settings,
    media,
    capability,
  });

  // The field the publication sends as the message, in the same order.
  const field = ['body', 'caption', 'description']
    .map((key) => capability.fields.find((item) => item.key === key))
    .find((item) => !!item);
  if (!field) {
    return { value: '', html: false, notes: [] };
  }
  const normalized = fields[field.key].value;
  const value = publishedFieldValue(normalized, field, media);
  // Another text than the normalized body means the classic media caption.
  const caption =
    field.dialect === 'telegram-rich-html' && value !== normalized
      ? capability.fields.find(({ key }) => key === 'caption')
      : undefined;
  const limit = field.limit;
  const measured =
    limit &&
    measureContent(normalizedFieldLimitValue(normalized, field), limit);
  const messages = measured?.exceeded
    ? splitFieldValue(normalized, field)
    : undefined;
  const has = (code: string) => diagnostics.some((item) => item.code === code);

  const notes = formattingNotes(html, value, caption ?? field);
  if (has('raw-url-removed')) {
    notes.push('raw-urls-removed');
  }
  if (
    ['markdown', 'discord-markdown', 'slack-mrkdwn'].includes(field.dialect) &&
    /<(?:strong|em|a|ul|ol)\b/.test(html)
  ) {
    notes.push('markup-source');
  }
  if (caption && has('media-text-split')) {
    notes.push('text-after-media');
  }
  if (has('unsupported-media') || has('too-many-media')) {
    notes.push('media-rejected');
  }

  return {
    value,
    ...(messages && messages.length > 1 ? { messages } : {}),
    html: field.dialect === 'html' || field.dialect === 'telegram-rich-html',
    notes: Array.from(new Set(notes)),
    ...(limit && measured
      ? {
          counter: {
            measured: measured.measured,
            max: limit.max,
            exceeded: measured.exceeded && !messages,
          },
        }
      : {}),
  };
};
