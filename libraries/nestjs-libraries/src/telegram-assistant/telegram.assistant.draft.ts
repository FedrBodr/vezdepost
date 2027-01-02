import type { KeyValueStore } from '@gitroom/nestjs-libraries/integrations/social/telegram.kv.store';
import {
  InlineKeyboard,
  TELEGRAM_DOWNLOAD_MAX_BYTES,
  TelegramAssistantUpdate,
} from '@gitroom/nestjs-libraries/telegram-assistant/telegram.assistant.api';
import { appUrl, urlLabel } from '@gitroom/helpers/utils/site.url';

const DRAFT_TTL_MS = 60 * 60 * 1_000;

/** Formats the dashboard pipeline accepts (also enforced when storing). */
export const PUBLISHABLE_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'video/mp4',
]);
const MAX_FILES = 10;

export type DraftFile = { fileId: string; kind: 'image' | 'video' };
export type Draft = {
  text: string;
  files: DraftFile[];
  selected: string[];
  panelMessageId?: number | string;
};
export type DraftChannel = {
  id: string;
  name: string;
  providerIdentifier: string;
};
type Message = NonNullable<TelegramAssistantUpdate['message']>;

export const emptyDraft = (): Draft => ({ text: '', files: [], selected: [] });

const fileOf = (
  message: Message
): { file?: DraftFile; size?: number; unsupported?: boolean } => {
  if (message.photo?.length) {
    const largest = message.photo[message.photo.length - 1];
    return {
      file: { fileId: largest.file_id, kind: 'image' },
      size: largest.file_size,
    };
  }
  if (message.video) {
    if (
      message.video.mime_type &&
      !PUBLISHABLE_MIME.has(message.video.mime_type)
    ) {
      return { unsupported: true };
    }
    return {
      file: { fileId: message.video.file_id, kind: 'video' },
      size: message.video.file_size,
    };
  }
  if (message.document) {
    const mime = message.document.mime_type || '';
    const kind = !PUBLISHABLE_MIME.has(mime)
      ? undefined
      : mime.startsWith('image/')
      ? 'image'
      : 'video';
    return kind
      ? {
          file: { fileId: message.document.file_id, kind },
          size: message.document.file_size,
        }
      : { unsupported: true };
  }
  return {};
};

export type DraftInput = {
  text: string;
  file?: DraftFile & { size?: number };
  unsupported?: boolean;
};

/** Adds one incoming message to the draft; the draft is unchanged on error. */
export const addToDraft = (
  draft: Draft,
  input: DraftInput,
  maxFileBytes: number
): { draft: Draft; error?: 'unsupported' | 'too_large' | 'too_many' } => {
  const { file, unsupported } = input;
  if (unsupported) {
    return { draft, error: 'unsupported' };
  }
  if (file && (file.size ?? 0) > maxFileBytes) {
    return { draft, error: 'too_large' };
  }
  if (file && draft.files.length >= MAX_FILES) {
    return { draft, error: 'too_many' };
  }
  const text = input.text.trim();
  return {
    draft: {
      ...draft,
      text: [draft.text, text].filter(Boolean).join('\n\n'),
      files: file
        ? [...draft.files, { fileId: file.fileId, kind: file.kind }]
        : draft.files,
    },
  };
};

/** Adds a Telegram message to the draft; the draft is unchanged on error. */
export const addMessageToDraft = (
  draft: Draft,
  message: Message
): { draft: Draft; error?: 'unsupported' | 'too_large' | 'too_many' } => {
  const { file, size, unsupported } = fileOf(message);
  return addToDraft(
    draft,
    {
      text: (message.text ?? message.caption ?? '').trim(),
      file: file ? { ...file, size } : undefined,
      unsupported,
    },
    TELEGRAM_DOWNLOAD_MAX_BYTES
  );
};

export const toggleChannel = (draft: Draft, channelId: string): Draft => ({
  ...draft,
  selected: draft.selected.includes(channelId)
    ? draft.selected.filter((id) => id !== channelId)
    : [...draft.selected, channelId],
});

export const renderPanel = (
  draft: Draft,
  channels: DraftChannel[]
): { text: string; keyboard: InlineKeyboard } => ({
  text: [
    '📝 Черновик',
    `Текст: ${draft.text.length} симв.`,
    `Файлы: ${draft.files.length}`,
    '',
    channels.length
      ? 'Выберите каналы и нажмите «Опубликовать». Можно дослать ещё текст или файлы.'
      : `Нет подключённых каналов — подключите их на ${urlLabel(appUrl())}.`,
  ].join('\n'),
  keyboard: {
    inline_keyboard: [
      ...channels.map((channel) => [
        {
          text: `${draft.selected.includes(channel.id) ? '✅' : '▫️'} ${
            channel.name
          } · ${channel.providerIdentifier}`,
          callback_data: `t:${channel.id}`,
        },
      ]),
      [
        { text: '🚀 Опубликовать', callback_data: 'p' },
        { text: '🗑 Сбросить', callback_data: 'r' },
      ],
    ],
  },
});

export { plainTextToHtml } from '@gitroom/nestjs-libraries/quick-post/quick.post.service';

/** Numeric keys are Telegram user ids (legacy key format); strings are transport-scoped. */
const draftKey = (key: number | string) =>
  typeof key === 'number'
    ? `tg-assistant:draft:${key}`
    : `assistant:draft:${key}`;

export class DraftStore {
  constructor(private readonly store: KeyValueStore) {}

  async get(telegramUserId: number | string): Promise<Draft> {
    const raw = await this.store.get(draftKey(telegramUserId));
    return raw ? JSON.parse(raw) : emptyDraft();
  }

  async save(telegramUserId: number | string, draft: Draft) {
    await this.store.set(
      draftKey(telegramUserId),
      JSON.stringify(draft),
      'PX',
      DRAFT_TTL_MS
    );
  }

  async clear(telegramUserId: number | string) {
    await this.store.del(draftKey(telegramUserId));
  }
}
