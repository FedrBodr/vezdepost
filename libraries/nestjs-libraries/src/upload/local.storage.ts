import { IUploadProvider, UploadedStream } from './upload.interface';
import { createWriteStream, mkdirSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import {
  readMediaSourceBuffer,
  removeLocalUploadFile,
  uploadObjectKey,
} from '@gitroom/helpers/utils/media.source';
import {
  ObjectStorageUnavailableError,
  replaceObjectWithEmpty,
} from '@gitroom/helpers/utils/object.storage';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
// counts what the posts read from the object storage, in every process
import './object.storage.reads';
import { parseDataUrl } from '@gitroom/nestjs-libraries/upload/data.url';
import { QUICKTIME_MIME } from '@gitroom/helpers/utils/quicktime.constants';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { fileTypeFromBuffer } = require('file-type');

export const LOCAL_STORAGE_ALLOWED_MIME = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/tiff',
  'video/mp4',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/ogg',
]);

// Set for a day when a file is deleted: whoever copies files to the object
// storage must not bring this one back. Without the file on the disk nothing
// else tells a deleted file from a moved one.
const REMOVED_OBJECT_SECONDS = 24 * 60 * 60;
export const removedObjectKey = (key: string) => `objectStorageRemoved:${key}`;
// Redis itself waits for a lost connection forever
const MARK_TIMEOUT_MS = 5_000;

async function markRemoved(key: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      ioRedis.set(
        removedObjectKey(key),
        Date.now(),
        'EX',
        REMOVED_OBJECT_SECONDS
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(reject, MARK_TIMEOUT_MS);
      }),
    ]);
  } catch {
    throw new ObjectStorageUnavailableError('the mark was not saved');
  } finally {
    clearTimeout(timer);
  }
}

export class LocalStorage implements IUploadProvider {
  constructor(private uploadDirectory: string) {}

  // Files live under /YYYY/MM/DD with a random name; creates the folder
  private newFilePath(ext: string) {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');

    const innerPath = `/${year}/${month}/${day}`;
    const dir = `${this.uploadDirectory}${innerPath}`;
    mkdirSync(dir, { recursive: true });

    const randomName = Array(32)
      .fill(null)
      .map(() => Math.round(Math.random() * 16).toString(16))
      .join('');

    const filename = `${randomName}.${ext}`;
    return {
      filename,
      filePath: `${dir}/${filename}`,
      path: process.env.FRONTEND_URL + '/uploads' + `${innerPath}/${filename}`,
    };
  }

  async uploadSimple(path: string) {
    const dataUrl = path.startsWith('data:') ? parseDataUrl(path) : null;

    let body: Buffer;
    if (dataUrl) {
      body = dataUrl.buffer;
    } else {
      body = await readMediaSourceBuffer(path);
    }

    // Never trust the claimed mime/extension (data URL header, remote
    // content-type, or URL path): sniff the real type from the bytes and
    // only accept the allow-list, otherwise an attacker could write an
    // arbitrary file (e.g. .html/.svg with embedded script) into the
    // publicly served uploads directory on the app's own origin.
    const detected = await fileTypeFromBuffer(body);
    if (!detected || !LOCAL_STORAGE_ALLOWED_MIME.has(detected.mime)) {
      throw new Error('Unsupported file type.');
    }

    const { filePath, path: publicUrl } = this.newFilePath(detected.ext);
    // Logic to save the file to the filesystem goes here
    writeFileSync(filePath, body);

    return publicUrl;
  }

  async uploadFile(file: Express.Multer.File): Promise<any> {
    try {
      const detected = await fileTypeFromBuffer(file.buffer);
      if (!detected || !LOCAL_STORAGE_ALLOWED_MIME.has(detected.mime)) {
        throw new Error('Unsupported file type.');
      }
      const safeMime = detected.mime;

      const { filename, filePath, path } = this.newFilePath(detected.ext);
      writeFileSync(filePath, file.buffer);

      return {
        filename,
        path,
        mimetype: safeMime,
        originalname: filename,
      };
    } catch (err) {
      console.error('Error uploading file to Local Storage:', err);
      throw err;
    }
  }

  async uploadStream(
    stream: Readable,
    mimetype: string,
    ext: string
  ): Promise<UploadedStream> {
    try {
      // QuickTime is only ever stored on its way to LocalMediaProcessor; the
      // routes that cannot wait for the conversion refuse it beforehand
      if (
        !LOCAL_STORAGE_ALLOWED_MIME.has(mimetype) &&
        mimetype !== QUICKTIME_MIME
      ) {
        throw new Error('Unsupported file type.');
      }

      const { filename, filePath, path } = this.newFilePath(ext);
      try {
        await pipeline(stream, createWriteStream(filePath));
      } catch (err) {
        // Don't leave a truncated file behind (size cap hit, remote closed, ...)
        await removeLocalUploadFile(resolve(filePath)).catch(() => {});
        throw err;
      }

      return {
        filename,
        path,
        mimetype,
        originalname: filename,
      };
    } catch (err) {
      console.error('Error streaming file to Local Storage:', err);
      throw err;
    }
  }

  // Accepts either the public URL or the filesystem path. True means that the
  // file does not open and will not come back; a storage that did not answer is
  // an error, and the call can be repeated.
  async removeFile(filePath: string): Promise<boolean> {
    if (!(await removeLocalUploadFile(filePath))) {
      return false;
    }

    const key = uploadObjectKey(filePath);
    if (!key) {
      return true;
    }

    await markRemoved(key);
    // also when there is no object: an empty one keeps out a late copy
    await replaceObjectWithEmpty(key);
    // the file could have been returned to the disk in between
    return removeLocalUploadFile(filePath);
  }
}
