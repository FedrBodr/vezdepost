import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Request, Response } from 'express';
import {
  InvalidMediaSourceError,
  StoredObject,
  getObjectDetails,
  withObjectRange,
} from '@gitroom/helpers/utils/media.source';
import {
  ObjectStorageUnavailableError,
  isObjectKey,
  objectStorageConfig,
} from '@gitroom/helpers/utils/object.storage';
import {
  countObjectFailure,
  countServedBytes,
  secondsUntilServed,
  syncObjectReads,
} from './object.storage.reads';

const MAX_READS = 20;
const MAX_WAITING = 100;
const SYNC_MS = 60_000;
// how often the limits look at a file that is being read
const COUNT_BYTES = 16 * 1024 * 1024;
// a slow client may take its time, only silence is cut off
const BODY_TIMEOUT_MS = 24 * 60 * 60 * 1_000;

// The same as in location /uploads/ of var/docker/nginx.conf, sound included:
// it goes as a download
const TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  mp4: 'video/mp4',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'none'; script-src 'none'; frame-ancestors 'none'; sandbox",
};

const clientAddress = (req: Request) =>
  String(req.headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim() ||
  req.ip ||
  'unknown';

const httpDate = (date?: Date) => date?.toUTCString();

// As nginx does it: every condition that was sent has to hold
function notModified(req: Request, { etag, modified }: StoredObject) {
  const since = req.headers['if-modified-since'];
  const match = req.headers['if-none-match'];
  if (!since && !match) return false;
  if (since && since !== httpDate(modified)) return false;
  return (
    !match ||
    match.trim() === '*' ||
    match.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)
  );
}

// Undefined: the whole file. Also for several ranges at once, the standard
// allows it.
function requestedRange(
  req: Request,
  { size, etag, modified }: StoredObject
): { start: number; end: number } | 'refused' | undefined {
  const range = /^bytes=(.*)$/i.exec(req.headers.range || '')?.[1].trim();
  if (range === undefined || range.includes(',')) return undefined;
  const condition = req.headers['if-range'];
  if (condition && condition !== etag && condition !== httpDate(modified)) {
    return undefined;
  }
  const [, from, to] = /^(\d*)-(\d*)$/.exec(range) || [];
  if (!from && !to) return 'refused';
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  return start > end ? 'refused' : { start, end };
}

// Serves an upload that has left the disk. Nothing of the storage is visible
// from outside: the headers are ours and an error has no details.
@Injectable()
export class ObjectStorageDelivery implements OnModuleInit, OnModuleDestroy {
  reading = 0;
  silenceMs = 30_000;
  waitMs = 5_000;
  private queue: Array<(free: boolean) => void> = [];
  private sync?: ReturnType<typeof setInterval>;

  async onModuleInit() {
    if (!objectStorageConfig()) return;
    await syncObjectReads();
    this.sync = setInterval(() => syncObjectReads(), SYNC_MS).unref();
  }

  get waiting() {
    return this.queue.length;
  }

  onModuleDestroy() {
    clearInterval(this.sync);
  }

  async serve(req: Request, res: Response, key: string) {
    for (const name of res.getHeaderNames()) res.removeHeader(name);
    res.set(SECURITY_HEADERS);

    if (!objectStorageConfig() || !isObjectKey(key)) {
      return this.refuse(res, 404);
    }
    const address = clientAddress(req);
    const wait = Math.max(
      await secondsUntilServed('address', address),
      await secondsUntilServed('file', key)
    );
    if (wait) return this.refuse(res, 429, wait);
    if (!(await this.takePlace(res))) return this.refuse(res, 503, 5);

    try {
      await this.answer(req, res, key, address);
    } catch (error) {
      if (error instanceof ObjectStorageUnavailableError) {
        console.error(error.message);
        await countObjectFailure();
      }
      if (res.headersSent) {
        // the client sees that the file is not complete
        res.destroy();
      } else if (error instanceof InvalidMediaSourceError) {
        this.refuse(res, 404);
      } else {
        this.refuse(res, 503, 30);
      }
    } finally {
      // the place goes straight to the next one in the queue
      const next = this.queue.shift();
      if (next) next(true);
      else this.reading--;
    }
  }

  // A page asks for dozens of pictures at once, and a browser does not repeat a
  // refused one, so they wait for each other for a little while
  private async takePlace(res: Response): Promise<boolean> {
    if (this.reading < MAX_READS) {
      this.reading++;
      return true;
    }
    if (this.queue.length >= MAX_WAITING || res.destroyed) return false;

    return new Promise<boolean>((resolve) => {
      const settle = (free: boolean) => {
        clearTimeout(timer);
        res.off('close', leave);
        resolve(free);
      };
      const leave = () => {
        this.queue.splice(this.queue.indexOf(settle), 1);
        settle(false);
      };
      const timer = setTimeout(leave, this.waitMs);
      res.once('close', leave);
      this.queue.push(settle);
    });
  }

  private refuse(res: Response, status: number, retryAfter?: number) {
    res.status(status).set('Cache-Control', 'no-store');
    if (retryAfter) res.set('Retry-After', String(retryAfter));
    res.end();
  }

  private async answer(
    req: Request,
    res: Response,
    key: string,
    address: string
  ) {
    const details = await getObjectDetails(key);
    const { size, etag, modified } = details;
    const headers = {
      'Cache-Control': 'public, max-age=3600',
      ...(etag ? { ETag: etag } : {}),
      ...(modified ? { 'Last-Modified': httpDate(modified) } : {}),
    };
    if (notModified(req, details)) {
      return void res.status(304).set(headers).end();
    }

    const range = requestedRange(req, details);
    if (range === 'refused') {
      return void res.status(416).set('Content-Range', `bytes */${size}`).end();
    }
    const { start, end } = range || { start: 0, end: size - 1 };
    const begin = () =>
      res
        .status(range ? 206 : 200)
        .set(headers)
        .set({
          'Content-Length': String(end - start + 1),
          ...(range
            ? { 'Content-Range': `bytes ${start}-${end}/${size}` }
            : { 'Accept-Ranges': 'bytes' }),
        })
        // not res.type(): it would add a charset
        .setHeader(
          'Content-Type',
          TYPES[key.split('.').pop()!] || 'application/octet-stream'
        );
    if (req.method === 'HEAD') {
      begin();
      return void res.end();
    }

    let uncounted = 0;
    const overLimit = async () => {
      const bytes = uncounted;
      uncounted = 0;
      if (!bytes) return false;
      const over = [
        await countServedBytes('address', address, bytes),
        await countServedBytes('file', key, bytes),
      ];
      return over.includes(true);
    };
    try {
      await withObjectRange(
        key,
        {
          start,
          end,
          totalSize: size,
          maxBytes: Number.MAX_SAFE_INTEGER,
          bodyTimeoutMs: BODY_TIMEOUT_MS,
          idleTimeoutMs: this.silenceMs,
          onBytes: (bytes) => (uncounted += bytes),
        },
        async ({ stream }) => {
          begin();
          const send = async () => {
            for await (const chunk of stream) {
              if (uncounted >= COUNT_BYTES && (await overLimit())) {
                throw new Error('The daily limit is reached');
              }
              if (!res.write(chunk)) await this.until(res, 'drain');
            }
            res.end();
            await this.until(res, 'finish');
          };
          let gone: () => void;
          const closed = new Promise<never>((_, reject) => {
            gone = () => reject(new Error('The client is gone'));
            res.destroyed ? gone() : res.once('close', gone);
          });
          try {
            await Promise.race([send(), closed]);
          } finally {
            res.off('close', gone!);
          }
        }
      );
    } finally {
      await overLimit();
    }
  }

  private until(res: Response, event: 'drain' | 'finish') {
    return new Promise<void>((resolve, reject) => {
      if (event === 'finish' && res.writableFinished) return resolve();
      const silence = setTimeout(
        () => reject(new Error('The client takes nothing')),
        this.silenceMs
      );
      res.once(event, () => {
        clearTimeout(silence);
        resolve();
      });
    });
  }
}
