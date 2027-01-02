import { isAbsolute, relative, resolve, sep } from 'node:path';
import { normalizedLocalMediaPath } from './valid.url.path';

export function resolveLocalUploadFilePath(
  mediaPath: string,
  uploadDirectory = process.env.UPLOAD_DIRECTORY
): string | undefined {
  const relativeMediaPath = normalizedLocalMediaPath(mediaPath);
  if (!relativeMediaPath || !uploadDirectory) {
    return undefined;
  }

  const root = resolve(uploadDirectory);
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(mediaPath.split(/[?#]/, 1)[0]).replace(
      /\\/g,
      '/'
    );
  } catch {
    return undefined;
  }
  const file = isAbsolute(decodedPath)
    ? resolve(decodedPath)
    : resolve(root, relativeMediaPath);
  const relation = relative(root, file);
  if (
    relation === '..' ||
    relation.startsWith(`..${sep}`) ||
    isAbsolute(relation)
  ) {
    return undefined;
  }
  return file;
}

export function resolveAppOwnedLocalUploadFilePath(
  mediaUrl: string
): string | undefined {
  if ((process.env.STORAGE_PROVIDER || 'local') !== 'local') {
    return undefined;
  }

  try {
    const frontend = new URL(process.env.FRONTEND_URL || '');
    const media = new URL(mediaUrl);
    const publicUploads = new URL('/uploads/', frontend);
    if (
      media.origin !== frontend.origin ||
      !media.pathname.startsWith(publicUploads.pathname)
    ) {
      return undefined;
    }
    return resolveLocalUploadFilePath(
      media.pathname.slice(publicUploads.pathname.length)
    );
  } catch {
    return undefined;
  }
}

// Whether a public URL points at a file of our uploads: on this site, on one of
// its previous addresses, or in the bucket. Says nothing about the file itself,
// it may be deleted by now.
export function isStoredUploadUrl(url: string): boolean {
  const storages = [
    process.env.FRONTEND_URL,
    ...(process.env.UPLOAD_PREVIOUS_URLS || '').split(','),
  ]
    .map((site) => (site || '').trim().replace(/\/+$/, ''))
    .filter((site) => URL.canParse(site))
    .map((site) => `${site}/uploads`);
  if (
    process.env.STORAGE_PROVIDER === 'cloudflare' &&
    process.env.CLOUDFLARE_BUCKET_URL
  ) {
    storages.push(process.env.CLOUDFLARE_BUCKET_URL.replace(/\/+$/, ''));
  }

  try {
    const file = new URL(url);
    if (!/^https?:$/.test(file.protocol) || file.username || file.password) {
      return false;
    }
    return storages.some((storage) => {
      const base = new URL(storage);
      const folder = base.pathname.replace(/\/*$/, '/');
      return (
        file.host === base.host &&
        file.pathname.startsWith(folder) &&
        !!normalizedLocalMediaPath(file.pathname.slice(folder.length))
      );
    });
  } catch {
    return false;
  }
}
