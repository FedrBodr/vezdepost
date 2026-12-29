import { describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import sharp from 'sharp';
import {
  buildProbeArgs,
  buildStoryLinkArea,
  buildStoryVideoArgs,
  prepareStoryPhoto,
  prepareStoryVideo,
  renderStoryLinkLayer,
  storyLinkLabel,
} from './telegram.stories.media';
import { runSerially } from '@gitroom/nestjs-libraries/upload/ffmpeg';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('prepareStoryPhoto', () => {
  it('converts a landscape image to a 1080x1920 JPEG', async () => {
    const input = await sharp({
      create: {
        width: 1600,
        height: 900,
        channels: 3,
        background: '#3366ff',
      },
    })
      .png()
      .toBuffer();

    const output = await prepareStoryPhoto(input);
    const meta = await sharp(output).metadata();

    expect([meta.width, meta.height, meta.format]).toEqual([
      1080,
      1920,
      'jpeg',
    ]);
    expect(output.length).toBeLessThanOrEqual(10 * 1024 * 1024);
  });
});

describe('storyLinkLabel', () => {
  it.each([
    ['https://vezdego.ru/2d', 'VEZDEGO.RU/2D'],
    ['https://www.vezdego.ru/', 'VEZDEGO.RU'],
    ['https://vezdego.ru/a/?utm_source=tg#b', 'VEZDEGO.RU/A'],
    ['https://вездепост.рф/блог', 'ВЕЗДЕПОСТ.РФ/БЛОГ'],
    ['https://münchen.de', 'XN--MNCHEN-3YA.DE'],
    ['https://a.ru/%E0%A4%A', 'A.RU/%E0%A4%A'],
  ])('%s -> %s', (url, label) => {
    expect(storyLinkLabel(url)).toBe(label);
  });

  it('shortens a long address', () => {
    const label = storyLinkLabel(
      `https://vezdego.ru/${'long-path/'.repeat(9)}`
    );

    expect(label).toMatch(/^VEZDEGO\.RU\/LONG-.*[A-Z]…$/);
  });
});

describe('link sticker', () => {
  const link = (position: 'top' | 'center' | 'bottom', url?: string) => ({
    url: url || 'https://vezdego.ru/2d',
    position,
  });

  /** Bounds of the white plate in percent of the layer. */
  const plateBounds = async (layer: Buffer) => {
    const { data, info } = await sharp(layer)
      .raw()
      .toBuffer({ resolveWithObject: true });
    let [left, right, top, bottom] = [info.width, 0, info.height, 0];
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        const at = (y * info.width + x) * info.channels;
        if (data[at + 3] === 255 && data[at] > 250) {
          left = Math.min(left, x);
          right = Math.max(right, x + 1);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y + 1);
        }
      }
    }
    return {
      width: ((right - left) / info.width) * 100,
      height: ((bottom - top) / info.height) * 100,
      x: ((left + right) / 2 / info.width) * 100,
      y: ((top + bottom) / 2 / info.height) * 100,
    };
  };

  it.each([
    ['top', 1080],
    ['center', 720],
    ['bottom', 720],
    ['bottom', 1080],
  ] as const)(
    'puts the area over the drawn %s plate at %i px',
    async (position, width) => {
      const plate = await plateBounds(
        await renderStoryLinkLayer(link(position), width)
      );
      const { position: area } = buildStoryLinkArea(link(position));

      expect(Math.abs(area.x_percentage - plate.x)).toBeLessThan(0.3);
      expect(Math.abs(area.y_percentage - plate.y)).toBeLessThan(0.3);
      expect(Math.abs(area.width_percentage - plate.width)).toBeLessThan(0.4);
      expect(Math.abs(area.height_percentage - plate.height)).toBeLessThan(0.4);
    }
  );

  it('outlines the plate so that it shows on a white photo', async () => {
    const white = await sharp({
      create: { width: 1080, height: 1920, channels: 3, background: '#fff' },
    })
      .png()
      .toBuffer();
    const { position: area } = buildStoryLinkArea(link('center'));
    const { data, info } = await sharp(
      await prepareStoryPhoto(white, link('center'))
    )
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const plateTop = Math.round(
      ((area.y_percentage - area.height_percentage / 2) / 100) * info.height
    );
    const pixel = (y: number) =>
      data[(y * info.width + info.width / 2) * info.channels];

    expect(pixel(plateTop + 10) - pixel(plateTop - 1)).toBeGreaterThan(40);
  });

  it.each(['top', 'center', 'bottom'] as const)(
    'keeps the %s area inside the frame and off the Telegram interface',
    (position) => {
      const { position: area, type } = buildStoryLinkArea(
        link(position, `https://vezdego.ru/${'w'.repeat(200)}`)
      );

      expect(area.width_percentage).toBeLessThanOrEqual(86);
      expect(area.x_percentage).toBeCloseTo(50, 1);
      expect(
        area.y_percentage - area.height_percentage / 2
      ).toBeGreaterThanOrEqual(14);
      expect(
        area.y_percentage + area.height_percentage / 2
      ).toBeLessThanOrEqual(83);
      expect(type).toEqual({
        type: 'link',
        url: `https://vezdego.ru/${'w'.repeat(200)}`,
      });
    }
  );
});

describe('ffmpeg arguments', () => {
  it('builds an H.265 720x1280 story with one key frame per second', () => {
    const args = buildStoryVideoArgs('/in.mov', '/out.mp4');

    expect(args).toEqual(
      expect.arrayContaining([
        '-i',
        '/in.mov',
        '-c:v',
        'libx265',
        '-tag:v',
        'hvc1',
        '-movflags',
        '+faststart',
      ])
    );
    expect(args.join(' ')).toContain(
      'scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280'
    );
    expect(args.join(' ')).toContain('keyint=30:min-keyint=30');
    expect(args.at(-1)).toBe('/out.mp4');
  });

  it('overlays the link layer and keeps an optional sound track', () => {
    const args = buildStoryVideoArgs('/in.mov', '/out.mp4', '/link.png');

    expect(args).not.toContain('-vf');
    expect(args.join(' ')).toContain('-i /in.mov -i /link.png');
    expect(args.join(' ')).toContain('[story][1:v]overlay=0:0[out]');
    expect(args.join(' ')).toContain('-map [out] -map 0:a:0?');
  });

  it('probes the container duration of a local MP4/MOV file only', () => {
    expect(buildProbeArgs('/in.mp4')).toEqual([
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      '/in.mp4',
    ]);
  });

  it('restricts transcoder input to local MP4/MOV files', () => {
    const args = buildStoryVideoArgs('/in.mov', '/out.mp4');
    const input = args.indexOf('-i');

    expect(args.slice(input - 4, input)).toEqual([
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
    ]);
  });
});

describe('runSerially', () => {
  it('runs heavy jobs one at a time', async () => {
    let active = 0;
    let peak = 0;
    const job = () =>
      runSerially(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
      });

    await Promise.all([job(), job(), job()]);

    expect(peak).toBe(1);
  }, 20_000);

  it('keeps running after a failed job', async () => {
    await expect(
      runSerially(async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    await expect(runSerially(async () => 'ok')).resolves.toBe('ok');
  }, 20_000);
});

describe.skipIf(!hasFfmpeg)('prepareStoryVideo (real ffmpeg)', () => {
  const makeVideo = (seconds: number) =>
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `testsrc=size=1280x720:rate=30:duration=${seconds}`,
        '-f',
        'mp4',
        '-movflags',
        'frag_keyframe+empty_moov',
        'pipe:1',
      ],
      { maxBuffer: 64 * 1024 * 1024 }
    );

  it('transcodes a short clip', async () => {
    const { file, durationSeconds } = await prepareStoryVideo(makeVideo(2));

    expect(durationSeconds).toBeGreaterThan(1.5);
    expect(file.length).toBeGreaterThan(0);
  }, 120_000);

  it('draws the link sticker on a clip', async () => {
    const { file, durationSeconds } = await prepareStoryVideo(makeVideo(1), {
      url: 'https://vezdego.ru/2d',
      position: 'bottom',
    });

    expect(durationSeconds).toBeLessThan(1.5);
    expect(file.length).toBeGreaterThan(0);
  }, 120_000);

  it('rejects clips longer than 60 seconds', async () => {
    await expect(prepareStoryVideo(makeVideo(61))).rejects.toThrow('60');
  }, 120_000);
});
