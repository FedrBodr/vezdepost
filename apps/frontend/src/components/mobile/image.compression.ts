import i18next from '@gitroom/react/translation/i18next';
import {
  QUICKTIME_MAX_BYTES,
  QUICKTIME_MIME,
} from '@gitroom/helpers/utils/quicktime.constants';

export const COMPRESS_ABOVE_BYTES = 1.5 * 1024 * 1024;
export const MAX_SIDE = 2048;
export const IMAGE_LIMIT_BYTES = 10 * 1024 * 1024;
export const VIDEO_LIMIT_BYTES = 1024 * 1024 * 1024;
const JPEG_QUALITY = 0.85;

type FileLike = { type: string; size: number };

/** Still images only: GIFs would lose their animation. */
export const canCompress = (file: FileLike) =>
  file.type.startsWith('image/') && file.type !== 'image/gif';

export const shouldCompress = (
  file: FileLike,
  width?: number,
  height?: number
) => {
  if (!canCompress(file)) {
    return false;
  }
  if (file.size > COMPRESS_ABOVE_BYTES) {
    return true;
  }
  return Math.max(width || 0, height || 0) > MAX_SIDE;
};

export const targetSize = (width: number, height: number) => {
  const longest = Math.max(width, height);
  if (longest <= MAX_SIDE) {
    return { width, height };
  }
  const ratio = MAX_SIDE / longest;
  return {
    width: Math.round(width * ratio),
    height: Math.round(height * ratio),
  };
};

/** An iPhone recording: the server turns it into an MP4. */
export const isQuickTime = (file: { type: string; name: string }) =>
  file.type === QUICKTIME_MIME || /\.mov$/i.test(file.name);

/**
 * Formats the backend refuses that phones commonly produce. Checked before
 * any upload so the user gets a reason instead of a generic failure.
 */
export const typeProblem = (file: {
  type: string;
  name: string;
}): string | null => {
  const name = file.name.toLowerCase();
  if (
    file.type === 'image/heic' ||
    file.type === 'image/heif' ||
    /\.(heic|heif)$/.test(name)
  ) {
    return i18next.t('mobile_upload_heic', 'HEIC format is not supported');
  }
  if (
    !isQuickTime(file) &&
    ((file.type.startsWith('video/') && file.type !== 'video/mp4') ||
      /\.(3gp|webm|avi|mkv)$/.test(name))
  ) {
    return i18next.t('mobile_upload_video_format', 'Video: MP4 or MOV only');
  }
  return null;
};

/** Checked after compression, against the backend limits. */
export const sizeProblem = (
  file: FileLike & { name?: string }
): string | null => {
  if (isQuickTime({ type: file.type, name: file.name || '' })) {
    return file.size > QUICKTIME_MAX_BYTES
      ? i18next.t(
          'mobile_upload_video_500mb',
          'The video is over 500 MB — shorten it or send it as MP4'
        )
      : null;
  }
  if (file.type.startsWith('image/')) {
    return file.size > IMAGE_LIMIT_BYTES
      ? i18next.t('mobile_upload_photo_10mb', 'The photo is over 10 MB')
      : null;
  }
  if (file.type.startsWith('video/')) {
    return file.size > VIDEO_LIMIT_BYTES
      ? i18next.t('mobile_upload_video_1gb', 'The video is over 1 GB')
      : null;
  }
  return i18next.t(
    'mobile_upload_only_media',
    'Only photos or videos are allowed'
  );
};

const loadImage = (file: File) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('decode failed'));
    };
    image.src = url;
  });

/**
 * Format of the scaled-down copy: JPEG unless the source can carry
 * transparency and actually uses it, which a JPEG would paint black.
 */
export const outputType = (
  sourceType: string,
  rgba: Uint8ClampedArray
): 'image/png' | 'image/jpeg' => {
  if (sourceType === 'image/jpeg') {
    return 'image/jpeg';
  }
  for (let alpha = 3; alpha < rgba.length; alpha += 4) {
    if (rgba[alpha] < 255) {
      return 'image/png';
    }
  }
  return 'image/jpeg';
};

/** Browser only. Returns the original file when nothing needs doing or on any failure. */
export const compressImage = async (file: File): Promise<File> => {
  // Decode every still image: a small file can still exceed MAX_SIDE.
  if (!canCompress(file)) {
    return file;
  }
  try {
    const image = await loadImage(file);
    if (!shouldCompress(file, image.naturalWidth, image.naturalHeight)) {
      return file;
    }
    const { width, height } = targetSize(
      image.naturalWidth,
      image.naturalHeight
    );
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) {
      return file;
    }
    context.drawImage(image, 0, 0, width, height);
    const type = outputType(
      file.type,
      context.getImageData(0, 0, width, height).data
    );
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, type, JPEG_QUALITY)
    );
    if (!blob || blob.size >= file.size) {
      return file;
    }
    const extension = type === 'image/png' ? '.png' : '.jpg';
    const name = file.name.replace(/\.[^.]+$/, '') + extension;
    return new File([blob], name, { type });
  } catch {
    return file;
  }
};
