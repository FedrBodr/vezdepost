import { describe, expect, it, vi } from 'vitest';

vi.mock('@gitroom/react/translation/i18next', async () => {
  const { default: ru } = await import(
    '@gitroom/react/translation/locales/ru/translation.json'
  );
  return {
    default: {
      t: (key: string, fallback: string) =>
        (ru as Record<string, string>)[key] || fallback,
    },
  };
});
import {
  canCompress,
  outputType,
  shouldCompress,
  sizeProblem,
  targetSize,
  typeProblem,
} from './image.compression';

const MB = 1024 * 1024;

describe('shouldCompress', () => {
  it('compresses a large phone photo', () => {
    expect(shouldCompress({ type: 'image/jpeg', size: 6 * MB })).toBe(true);
    expect(
      shouldCompress({ type: 'image/jpeg', size: 1 * MB }, 4000, 3000)
    ).toBe(true);
  });

  it('leaves small images, GIFs and videos alone', () => {
    expect(
      shouldCompress({ type: 'image/png', size: 300 * 1024 }, 1200, 800)
    ).toBe(false);
    expect(shouldCompress({ type: 'image/gif', size: 8 * MB })).toBe(false);
    expect(shouldCompress({ type: 'video/mp4', size: 50 * MB })).toBe(false);
  });
});

describe('canCompress', () => {
  // compressImage decodes any such image to read its size: a small file
  // can still be wider than 2048 px.
  it('accepts a small still image, rejects GIFs and videos', () => {
    expect(canCompress({ type: 'image/jpeg', size: 700 * 1024 })).toBe(true);
    expect(canCompress({ type: 'image/gif', size: 100 })).toBe(false);
    expect(canCompress({ type: 'video/mp4', size: 100 })).toBe(false);
  });
});

describe('outputType', () => {
  // RGBA pixels as canvas getImageData returns them.
  const opaque = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);
  const transparent = new Uint8ClampedArray([10, 20, 30, 255, 0, 0, 0, 0]);

  it('keeps a PNG with transparency a PNG when it is scaled down', () => {
    expect(outputType('image/png', transparent)).toBe('image/png');
    expect(outputType('image/webp', transparent)).toBe('image/png');
  });

  it('turns opaque images and JPEGs into JPEG', () => {
    expect(outputType('image/png', opaque)).toBe('image/jpeg');
    expect(outputType('image/jpeg', transparent)).toBe('image/jpeg');
  });
});

describe('targetSize', () => {
  it('scales the long side down to 2048 and keeps the ratio', () => {
    expect(targetSize(4000, 3000)).toEqual({ width: 2048, height: 1536 });
    expect(targetSize(1000, 2000)).toEqual({ width: 1000, height: 2000 });
    expect(targetSize(1000, 4096)).toEqual({ width: 500, height: 2048 });
  });
});

describe('sizeProblem', () => {
  it('explains the limit for oversized files and unsupported types', () => {
    expect(sizeProblem({ type: 'image/jpeg', size: 11 * MB })).toBe(
      'Фото больше 10 МБ'
    );
    expect(sizeProblem({ type: 'video/mp4', size: 2 * 1024 * MB })).toBe(
      'Видео больше 1 ГБ'
    );
    expect(sizeProblem({ type: 'application/pdf', size: 1 })).toBe(
      'Можно только фото или видео'
    );
    expect(sizeProblem({ type: 'video/mp4', size: 20 * MB })).toBeNull();
    expect(sizeProblem({ type: 'video/quicktime', size: 501 * MB })).toBe(
      'Видео больше 500 МБ — сократите его или пришлите в формате MP4'
    );
    expect(
      sizeProblem({ type: '', name: 'IMG_1.MOV', size: 20 * MB })
    ).toBeNull();
  });
});

describe('typeProblem', () => {
  it('explains unsupported phone formats before uploading', () => {
    expect(typeProblem({ type: 'video/webm', name: 'a.webm' })).toBe(
      'Видео: только MP4 или MOV'
    );
    expect(typeProblem({ type: 'image/heic', name: 'a.heic' })).toBe(
      'Формат HEIC не поддерживается'
    );
    expect(typeProblem({ type: '', name: 'IMG_1.HEIC' })).toBe(
      'Формат HEIC не поддерживается'
    );
    expect(typeProblem({ type: 'video/mp4', name: 'a.mp4' })).toBeNull();
    expect(
      typeProblem({ type: 'video/quicktime', name: 'IMG_1.MOV' })
    ).toBeNull();
    expect(typeProblem({ type: '', name: 'IMG_1.MOV' })).toBeNull();
    expect(typeProblem({ type: 'image/jpeg', name: 'a.jpg' })).toBeNull();
  });
});
