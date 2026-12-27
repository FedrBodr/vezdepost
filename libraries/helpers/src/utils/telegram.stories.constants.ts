export const TELEGRAM_STORIES_IDENTIFIER = 'telegram-stories';
export const TELEGRAM_STORY_ACTIVE_PERIODS = [
  '21600',
  '43200',
  '86400',
  '172800',
] as const;
export const TELEGRAM_STORY_DEFAULT_ACTIVE_PERIOD = '86400';
export const TELEGRAM_STORY_MAX_FRAMES = 10;
export const TELEGRAM_STORY_CAPTION_MAX = 2048;
export const TELEGRAM_STORY_VIDEO_MAX_SECONDS = 60;

export const TELEGRAM_STORY_LINK_POSITIONS = [
  'bottom',
  'center',
  'top',
] as const;
export const TELEGRAM_STORY_LINK_MAX = 2048;
export const TELEGRAM_STORY_LINK_URL = {
  protocols: ['https'],
  require_protocol: true,
};
export const TELEGRAM_STORY_DEFAULT_LINK_POSITION = 'bottom';

export type TelegramStoryLinkPosition =
  (typeof TELEGRAM_STORY_LINK_POSITIONS)[number];
export type TelegramStoryLink = {
  url: string;
  position: TelegramStoryLinkPosition;
};
export type TelegramStoryFrameText = 'post' | 'none' | 'custom';
export type TelegramStoryFrameSetting = {
  mediaId?: string;
  text: TelegramStoryFrameText;
  caption?: string;
  link?: string;
  linkPosition?: TelegramStoryLinkPosition;
};

/** A frame binds to media by id (editor) or, without an id, by position (MCP). */
const findStoryFrame = (
  item: { id?: string },
  index: number,
  frames: TelegramStoryFrameSetting[]
) => {
  const byId = item.id
    ? frames.find((frame) => frame.mediaId === item.id)
    : undefined;
  const positional = frames[index];
  return byId ?? (positional && !positional.mediaId ? positional : undefined);
};

/**
 * Caption for every story of a series. The post text defaults to the first
 * story only.
 */
export const resolveStoryFrameCaptions = (
  postText: string,
  media: Array<{ id?: string }>,
  frames: TelegramStoryFrameSetting[] = []
): string[] =>
  media.map((item, index) => {
    const frame = findStoryFrame(item, index, frames);
    const text = frame?.text ?? (index === 0 ? 'post' : 'none');
    if (text === 'post') {
      return postText;
    }
    return text === 'custom' ? frame?.caption ?? '' : '';
  });

/** Link sticker for every story of a series, undefined where there is none. */
export const resolveStoryFrameLinks = (
  media: Array<{ id?: string }>,
  frames: TelegramStoryFrameSetting[] = []
): Array<TelegramStoryLink | undefined> =>
  media.map((item, index) => {
    const frame = findStoryFrame(item, index, frames);
    const url = String(frame?.link ?? '').trim();
    return url
      ? {
          url,
          position: frame?.linkPosition || TELEGRAM_STORY_DEFAULT_LINK_POSITION,
        }
      : undefined;
  });

export const isTelegramStoriesEnabledForOrg = (
  rawValue: string | undefined,
  orgId: string
) =>
  (rawValue || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .includes(orgId);
