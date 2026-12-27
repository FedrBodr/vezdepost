import sharp from 'sharp';
import { readFile, writeFile } from 'fs/promises';
import { join } from 'path';
import { domainToUnicode } from 'url';
import {
  TELEGRAM_STORY_VIDEO_MAX_SECONDS,
  TelegramStoryLink,
} from '@gitroom/helpers/utils/telegram.stories.constants';
import type { TelegramStoryArea } from '@gitroom/nestjs-libraries/integrations/social/telegram.business.api';
import { STORY_LINK_GLYPHS } from '@gitroom/nestjs-libraries/integrations/social/telegram.stories.link.glyphs';
import {
  runProcess,
  runSerially,
  SAFE_INPUT,
  withTempDir,
} from '@gitroom/nestjs-libraries/upload/ffmpeg';

const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const VIDEO_MAX_BYTES = 30 * 1024 * 1024;

// The link sticker, in pixels of a 1080x1920 story. Telegram covers the top of
// a story with the author's name and the bottom with the caption and the reply
// field, so the sticker keeps clear of both.
const STORY_WIDTH = 1080;
const STORY_HEIGHT = 1920;
const STICKER = {
  height: 128,
  radius: 38,
  padding: 42,
  icon: 64,
  gap: 20,
  fontSize: 62,
  capHeight: 0.7,
  maxWidth: 920,
};
const STICKER_TOP = {
  top: 280,
  center: (STORY_HEIGHT - STICKER.height) / 2,
  bottom: 1580 - STICKER.height,
};

const labelWidth = (label: string) =>
  [...label].reduce((width, char) => width + STORY_LINK_GLYPHS[char][0], 0) *
  (STICKER.fontSize / 1000);

/** The address as the sticker shows it: "https://www.a.ru/b/?c" -> "A.RU/B". */
export const storyLinkLabel = (url: string) => {
  const { hostname, pathname } = new URL(url);
  let path = pathname;
  try {
    path = decodeURI(pathname);
  } catch {
    // not UTF-8, stays encoded
  }
  // An address the sticker has no letters for stays in its encoded form.
  const [host, rest] = [
    [domainToUnicode(hostname), hostname],
    [path, pathname],
  ].map(
    (forms) =>
      forms
        .map((form) => form.toUpperCase())
        .find((form) => [...form].every((char) => STORY_LINK_GLYPHS[char])) ||
      ''
  );
  const label = `${host.replace(/^WWW\./, '')}${rest.replace(/\/+$/, '')}`;

  const maxWidth =
    STICKER.maxWidth - 2 * STICKER.padding - STICKER.icon - STICKER.gap;
  if (labelWidth(label) <= maxWidth) {
    return label;
  }
  const chars = [...label];
  while (labelWidth(`${chars.join('')}…`) > maxWidth) {
    chars.pop();
  }
  return `${chars.join('').replace(/[-./_]+$/, '')}…`;
};

const stickerBox = (link: TelegramStoryLink) => {
  const label = storyLinkLabel(link.url);
  const width = Math.ceil(
    2 * STICKER.padding + STICKER.icon + STICKER.gap + labelWidth(label)
  );
  return {
    label,
    width,
    left: (STORY_WIDTH - width) / 2,
    top: STICKER_TOP[link.position],
  };
};

/** The tappable area right over the drawn sticker. */
export const buildStoryLinkArea = (
  link: TelegramStoryLink
): TelegramStoryArea => {
  const { width, left, top } = stickerBox(link);
  const percent = (value: number, total: number) =>
    Number(((value / total) * 100).toFixed(3));
  return {
    position: {
      x_percentage: percent(left + width / 2, STORY_WIDTH),
      y_percentage: percent(top + STICKER.height / 2, STORY_HEIGHT),
      width_percentage: percent(width, STORY_WIDTH),
      height_percentage: percent(STICKER.height, STORY_HEIGHT),
      rotation_angle: 0,
      corner_radius_percentage: percent(STICKER.radius, STORY_WIDTH),
    },
    type: { type: 'link', url: new URL(link.url).href },
  };
};

/** A transparent layer of the whole story with the link sticker on it. */
export const renderStoryLinkLayer = (
  link: TelegramStoryLink,
  storyWidth: number
): Promise<Buffer> => {
  const { label, width, left, top } = stickerBox(link);
  const scale = STICKER.fontSize / 1000;
  const middle = top + STICKER.height / 2;
  const iconLeft = left + STICKER.padding;
  const baseline = middle + (STICKER.fontSize * STICKER.capHeight) / 2;
  let x = iconLeft + STICKER.icon + STICKER.gap;
  const text = [...label]
    .map((char) => {
      const [advance, path] = STORY_LINK_GLYPHS[char];
      const glyph = `<path transform="translate(${x} ${baseline}) scale(${scale} ${-scale})" d="${path}"/>`;
      x += advance * scale;
      return glyph;
    })
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${storyWidth}" height="${
    (storyWidth * STORY_HEIGHT) / STORY_WIDTH
  }" viewBox="0 0 ${STORY_WIDTH} ${STORY_HEIGHT}">
<defs><filter id="shadow" x="-20%" y="-50%" width="140%" height="220%"><feGaussianBlur stdDeviation="14"/></filter></defs>
<rect x="${left}" y="${top + 8}" width="${width}" height="${
    STICKER.height
  }" rx="${
    STICKER.radius
  }" fill="#000" fill-opacity="0.35" filter="url(#shadow)"/>
<rect x="${left - 1}" y="${top - 1}" width="${width + 2}" height="${
    STICKER.height + 2
  }" rx="${
    STICKER.radius + 1
  }" fill="none" stroke="#000" stroke-opacity="0.2" stroke-width="2"/>
<rect x="${left}" y="${top}" width="${width}" height="${STICKER.height}" rx="${
    STICKER.radius
  }" fill="#fff"/>
<g transform="translate(${iconLeft} ${middle - STICKER.icon / 2}) scale(${
    STICKER.icon / 24
  }) rotate(-45 12 12)" fill="none" stroke="#2481cc" stroke-width="2.6" stroke-linecap="round"><path d="M9.5 7H7a5 5 0 0 0 0 10h2.5M14.5 7H17a5 5 0 0 1 0 10h-2.5M8.5 12h7"/></g>
<g fill="#2481cc">${text}</g>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
};

/** Fits the photo into 1080x1920 over a blurred cover of itself. */
export const prepareStoryPhoto = async (
  input: Buffer,
  link?: TelegramStoryLink
): Promise<Buffer> => {
  const background = await sharp(input)
    .rotate()
    .resize(1080, 1920, { fit: 'cover' })
    .blur(40)
    .toBuffer();
  const foreground = await sharp(input)
    .rotate()
    .resize(1080, 1920, { fit: 'inside' })
    .toBuffer();
  const output = await sharp(background)
    .composite([
      { input: foreground, gravity: 'center' },
      ...(link ? [{ input: await renderStoryLinkLayer(link, 1080) }] : []),
    ])
    .jpeg({ quality: 88 })
    .toBuffer();
  if (output.length > PHOTO_MAX_BYTES) {
    throw new Error('Story photo exceeds 10 MB after conversion');
  }
  return output;
};

// Telegram story video: 720x1280, H.265 in MPEG-4, a key frame every second,
// streamable (faststart).
const STORY_VIDEO_FILTER =
  'scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:color=black,fps=30';

export const buildStoryVideoArgs = (
  input: string,
  output: string,
  linkLayer?: string
) => [
  '-y',
  ...SAFE_INPUT,
  '-i',
  input,
  ...(linkLayer
    ? [
        '-i',
        linkLayer,
        '-filter_complex',
        `[0:v:0]${STORY_VIDEO_FILTER}[story];[story][1:v]overlay=0:0[out]`,
        '-map',
        '[out]',
        '-map',
        '0:a:0?',
      ]
    : ['-vf', STORY_VIDEO_FILTER]),
  '-c:v',
  'libx265',
  '-tag:v',
  'hvc1',
  '-preset',
  'fast',
  '-b:v',
  '3000k',
  '-maxrate',
  '3500k',
  '-bufsize',
  '7000k',
  '-x265-params',
  'keyint=30:min-keyint=30:scenecut=0',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  '-b:a',
  '128k',
  '-ac',
  '2',
  '-movflags',
  '+faststart',
  output,
];

export const buildProbeArgs = (input: string) => [
  '-v',
  'error',
  ...SAFE_INPUT,
  '-show_entries',
  'format=duration',
  '-of',
  'default=noprint_wrappers=1:nokey=1',
  input,
];

export const probeVideoDuration = async (path: string) => {
  const duration = Number(
    (await runProcess('ffprobe', buildProbeArgs(path))).trim()
  );
  if (!Number.isFinite(duration)) {
    throw new Error('Could not read the video duration');
  }
  return duration;
};

export const prepareStoryVideo = (input: Buffer, link?: TelegramStoryLink) =>
  withTempDir(async (dir) => {
    const source = join(dir, 'source');
    await writeFile(source, input);
    if ((await probeVideoDuration(source)) > TELEGRAM_STORY_VIDEO_MAX_SECONDS) {
      throw new Error('Story video must be at most 60 seconds long');
    }
    const linkLayer = link ? join(dir, 'link.png') : undefined;
    if (link && linkLayer) {
      await writeFile(linkLayer, await renderStoryLinkLayer(link, 720));
    }
    return runSerially(async (signal, encodeDir) => {
      const output = join(encodeDir, 'story.mp4');
      await runProcess(
        'ffmpeg',
        buildStoryVideoArgs(source, output, linkLayer),
        undefined,
        signal
      );
      const file = await readFile(output);
      if (file.length > VIDEO_MAX_BYTES) {
        throw new Error('Story video exceeds 30 MB after conversion');
      }
      return { file, durationSeconds: await probeVideoDuration(output) };
    });
  });
