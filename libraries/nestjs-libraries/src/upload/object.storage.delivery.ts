import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { isIPv4, isIPv6 } from 'node:net';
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
import { ipv6Hextets } from '@gitroom/helpers/utils/ssrf.safe.fetch';
import {
  countObjectFailure,
  countServed,
  flushObjectReads,
  isKnownMissing,
  rememberMissing,
  secondsUntilServed,
  syncObjectReads,
} from './object.storage.reads';

// At once: read for everybody and for one address, waiting for that, and open
// at all. A client that stopped taking its file is open but not read.
const MAX_READS = 20;
const MAX_ADDRESS_READS = 8;
const MAX_OPEN = 300;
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

// A home or a server gets a whole /64 of IPv6, so that is one address here
const clientAddress = (req: Request) => {
  const address =
    String(req.headers['x-forwarded-for'] || '')
      .split(',')[0]
      .trim() ||
    req.ip ||
    '';
  const mapped = /^::ffff:([\d.]+)$/i.exec(address)?.[1] || address;
  if (isIPv4(mapped)) return mapped;
  const groups = isIPv6(address) ? ipv6Hextets(address) : undefined;
  if (!groups) return 'unknown';
  const network = groups.slice(0, 4).map((group) => group.toString(16));
  return `${network.join(':')}::/64`;
};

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

// The client left or went silent: nothing is wrong on our side
class ClientGoneError extends Error {
  readonly name = 'ClientGoneError';
}

type Place = { address: string; paused: boolean };
type Waiting = { address: string; admit: () => void };

// Serves an upload that has left the disk. Nothing of the storage is visible
// from outside: the headers are ours and an error has no details.
@Injectable()
export class ObjectStorageDelivery implements OnModuleInit, OnModuleDestroy {
  reading = 0;
  paused = 0;
  silenceMs = 30_000;
  waitMs = 120_000;
  pauseMs = 1_000;
  maxWaiting = 100;
  maxAddressOpen = 60;
  private queue: Waiting[] = [];
  private addresses = new Map<string, { reading: number; open: number }>();
  private sync?: ReturnType<typeof setInterval>;

  async onModuleInit() {
    if (!objectStorageConfig()) return;
    await syncObjectReads();
    this.sync = setInterval(() => syncObjectReads(), SYNC_MS).unref();
  }

  async onModuleDestroy() {
    clearInterval(this.sync);
    await flushObjectReads().catch(() => undefined);
  }

  get waiting() {
    return this.queue.length;
  }

  async serve(req: Request, res: Response, key: string) {
    for (const name of res.getHeaderNames()) res.removeHeader(name);
    res.set(SECURITY_HEADERS);

    if (!objectStorageConfig() || !isObjectKey(key)) {
      return this.refuse(res, 404);
    }
    const address = clientAddress(req);
    let place: Place | undefined;
    try {
      const wait = Math.max(
        await secondsUntilServed('address', address),
        await secondsUntilServed('requests', address),
        await secondsUntilServed('file', key)
      );
      if (wait) return this.refuse(res, 429, wait);
      if (await isKnownMissing(key)) return this.refuse(res, 404);

      place = await this.takePlace(res, address);
      if (!place) return this.refuse(res, 503, 5);
      if (await countServed('requests', address, 1)) {
        return this.refuse(
          res,
          429,
          await secondsUntilServed('requests', address)
        );
      }
      await this.answer(req, res, key, place);
    } catch (error: any) {
      if (error instanceof ObjectStorageUnavailableError) {
        console.error(error.message);
        await countObjectFailure().catch(() => undefined);
      } else if (error instanceof InvalidMediaSourceError) {
        await rememberMissing(key).catch(() => undefined);
      } else if (!(error instanceof ClientGoneError)) {
        console.error(`An upload was not served: ${error?.name}`);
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
      if (place) this.leavePlace(place);
    }
  }

  private usage(address: string) {
    const usage = this.addresses.get(address) || { reading: 0, open: 0 };
    this.addresses.set(address, usage);
    return usage;
  }

  private canRead(address: string) {
    return (
      this.reading < MAX_READS &&
      this.usage(address).reading < MAX_ADDRESS_READS
    );
  }

  private startReading(address: string) {
    this.reading++;
    this.usage(address).reading++;
  }

  private stopReading(address: string) {
    this.reading--;
    this.usage(address).reading--;
    // the first one in the queue whose address may read more
    const next = this.queue.findIndex((waiting) =>
      this.canRead(waiting.address)
    );
    if (next >= 0) this.queue.splice(next, 1)[0].admit();
  }

  // A page asks for dozens of files at once, and a browser does not repeat a
  // refused one, so they wait for each other. Chrome takes some 10 MB of a video
  // for its preview: a page with 30 of them was complete after 36 seconds at
  // 10 MB/s, and waiting costs nothing. nginx has to wait for longer than this.
  private async takePlace(
    res: Response,
    address: string
  ): Promise<Place | undefined> {
    const usage = this.usage(address);
    const place = { address, paused: false };
    const open = this.reading + this.paused + this.queue.length;
    if (
      res.destroyed ||
      usage.open >= this.maxAddressOpen ||
      open >= MAX_OPEN ||
      (!this.canRead(address) && this.queue.length >= this.maxWaiting)
    ) {
      this.forget(address);
      return undefined;
    }
    usage.open++;
    if (this.canRead(address)) {
      this.startReading(address);
      return place;
    }

    const admitted = await new Promise<boolean>((resolve) => {
      const settle = (free: boolean) => {
        clearTimeout(timer);
        res.off('close', leave);
        resolve(free);
      };
      const waiting = {
        address,
        admit: () => {
          this.startReading(address);
          settle(true);
        },
      };
      const leave = () => {
        this.queue.splice(this.queue.indexOf(waiting), 1);
        settle(false);
      };
      const timer = setTimeout(leave, this.waitMs);
      res.once('close', leave);
      this.queue.push(waiting);
    });
    if (admitted) return place;
    usage.open--;
    this.forget(address);
    return undefined;
  }

  private leavePlace(place: Place) {
    if (place.paused) this.paused--;
    else this.stopReading(place.address);
    this.usage(place.address).open--;
    this.forget(place.address);
  }

  private forget(address: string) {
    if (!this.usage(address).open) this.addresses.delete(address);
  }

  private refuse(res: Response, status: number, retryAfter?: number) {
    res.status(status).set('Cache-Control', 'no-store');
    if (retryAfter) res.set('Retry-After', String(retryAfter));
    res.end();
  }

  private async answer(req: Request, res: Response, key: string, place: Place) {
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
        await countServed('address', place.address, bytes),
        await countServed('file', key, bytes),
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
              if (!res.write(chunk)) await this.until(res, 'drain', place);
            }
            res.end();
            await this.until(res, 'finish', place);
          };
          let gone: () => void;
          const closed = new Promise<never>((_, reject) => {
            gone = () => reject(new ClientGoneError());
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

  // A browser takes the beginning of a video and then leaves the connection
  // alone. Such a client gives its place to the others until it goes on, and is
  // let go when it stays silent.
  private async until(
    res: Response,
    event: 'drain' | 'finish',
    place: Place
  ): Promise<void> {
    if (event === 'finish' && res.writableFinished) return;
    const pause = setTimeout(() => {
      place.paused = true;
      this.paused++;
      this.stopReading(place.address);
    }, this.pauseMs);
    let silence: ReturnType<typeof setTimeout> | undefined;
    let done: () => void;
    let gone: () => void;
    try {
      await new Promise<void>((resolve, reject) => {
        done = resolve;
        gone = () => reject(new ClientGoneError());
        silence = setTimeout(gone, this.silenceMs);
        res.once(event, done);
        res.once('close', gone);
      });
      if (place.paused) {
        // it goes on at once: it has waited for its place already
        place.paused = false;
        this.paused--;
        this.startReading(place.address);
      }
    } finally {
      clearTimeout(pause);
      clearTimeout(silence);
      res.off(event, done!);
      res.off('close', gone!);
    }
  }
}
