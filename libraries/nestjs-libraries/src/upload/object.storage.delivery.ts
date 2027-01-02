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
  countServed,
  countTurnedAway,
  flushObjectReads,
  isKnownMissing,
  rememberMissing,
  secondsUntilServed,
  syncObjectReads,
} from './object.storage.reads';

// At once, for everybody and for one address
const MAX_READS = 20;
const MAX_ADDRESS_READS = 8;
// after so much a fast client lets a waiting one go on
const TURN_BYTES = 4 * 1024 * 1024;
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
  const range = /^bytes=(.*)$/i
    .exec(req.headers.range || '')?.[1]
    .replace(/ /g, '');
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

type Place = {
  address: string;
  paused: boolean;
  // since it has the place: how much was sent, how long the client took nothing
  sent: number;
  idleMs: number;
  // the same since the file was started
  allIdleMs: number;
  // set while the client takes nothing
  idleSince?: number;
  letGo?: () => void;
  leaving?: boolean;
};
type Waiting = { address: string; resumes: boolean; admit: () => void };

// Serves an upload that has left the disk. Nothing of the storage is visible
// from outside: the headers are ours and an error has no details.
@Injectable()
export class ObjectStorageDelivery implements OnModuleInit, OnModuleDestroy {
  reading = 0;
  paused = 0;
  silenceMs = 30_000;
  waitMs = 120_000;
  pauseMs = 1_000;
  // who took nothing for so long in all may be let go when somebody waits
  maxIdleMs = 10_000;
  // Started and not finished: read now or paused. Each of them keeps a connection
  // to the storage and some 2 MB, so there is an end to it.
  maxHeld = 100;
  maxAddressHeld = 30;
  // The rest waits. One address has maxAddressOpen of both, a small part of it.
  maxWaiting = 300;
  maxAddressOpen = 60;
  private queue: Waiting[] = [];
  private idle = new Set<Place>();
  private leaving = 0;
  private addresses = new Map<
    string,
    { reading: number; held: number; open: number }
  >();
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
      if (!place) {
        if (!res.destroyed) countTurnedAway();
        return this.refuse(res, 503, 5);
      }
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
    const usage = this.addresses.get(address) || {
      reading: 0,
      held: 0,
      open: 0,
    };
    this.addresses.set(address, usage);
    return usage;
  }

  private canRead(address: string) {
    return (
      this.reading < MAX_READS &&
      this.usage(address).reading < MAX_ADDRESS_READS
    );
  }

  private canStart(address: string) {
    return (
      this.canRead(address) &&
      this.reading + this.paused < this.maxHeld &&
      this.usage(address).held < this.maxAddressHeld
    );
  }

  private startReading(address: string) {
    this.reading++;
    this.usage(address).reading++;
  }

  private stopReading(address: string) {
    this.reading--;
    this.usage(address).reading--;
  }

  // Lets in everybody in the queue who may go on now, the first ones first
  private admit() {
    for (let index = 0; index < this.queue.length; ) {
      const { address, resumes, admit } = this.queue[index];
      if (resumes ? this.canRead(address) : this.canStart(address)) {
        this.queue.splice(index, 1);
        admit();
      } else {
        index++;
      }
    }
  }

  // All files that may be open are open and somebody waits: the clients that took
  // nothing for the longest time make room. A browser asks for the rest of a video
  // again by itself.
  private relieve() {
    if (this.reading + this.paused < this.maxHeld) return;
    const waiting = this.queue.filter(
      ({ address, resumes }) =>
        !resumes && this.usage(address).held < this.maxAddressHeld
    ).length;
    const now = Date.now();
    const idleMs = (place: Place) => place.allIdleMs + now - place.idleSince!;
    const places = [...this.idle]
      .filter((place) => idleMs(place) >= this.maxIdleMs)
      .sort((one, other) => idleMs(other) - idleMs(one))
      .slice(0, Math.max(0, waiting - this.leaving));
    for (const place of places) {
      this.idle.delete(place);
      this.leaving++;
      place.letGo!();
    }
  }

  // Resolves to false when the client left, or has waited for too long for a file
  // that was not started. `start` counts the place at the very moment it is given
  private inQueue(
    res: Response,
    address: string,
    resumes: boolean,
    start: () => void
  ) {
    return new Promise<boolean>((resolve) => {
      const settle = (free: boolean) => {
        clearTimeout(timer);
        res.off('close', leave);
        resolve(free);
      };
      const waiting: Waiting = {
        address,
        resumes,
        admit: () => {
          start();
          settle(true);
        },
      };
      const leave = () => {
        this.queue.splice(this.queue.indexOf(waiting), 1);
        settle(false);
      };
      const timer = resumes ? undefined : setTimeout(leave, this.waitMs);
      res.once('close', leave);
      // a file that was started goes before the new ones
      const firstNew = this.queue.findIndex((other) => !other.resumes);
      if (resumes && firstNew >= 0) this.queue.splice(firstNew, 0, waiting);
      else this.queue.push(waiting);
      this.relieve();
    });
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
    const free = this.canStart(address);
    if (
      res.destroyed ||
      usage.open >= this.maxAddressOpen ||
      (!free && this.queue.length >= this.maxWaiting)
    ) {
      this.forget(address);
      return undefined;
    }
    usage.open++;
    const start = () => {
      this.startReading(address);
      usage.held++;
    };
    if (free) start();
    else if (!(await this.inQueue(res, address, false, start))) {
      usage.open--;
      this.forget(address);
      return undefined;
    }
    return { address, paused: false, sent: 0, idleMs: 0, allIdleMs: 0 };
  }

  private leavePlace(place: Place) {
    this.idle.delete(place);
    if (place.leaving) this.leaving--;
    if (place.paused) this.paused--;
    else this.stopReading(place.address);
    const usage = this.usage(place.address);
    usage.open--;
    usage.held--;
    this.forget(place.address);
    this.admit();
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
              place.sent += chunk.length;
              if (place.sent >= TURN_BYTES) await this.giveTurn(res, place);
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
    // the short waits add up: a client that takes little by little is slow too
    const pause = setTimeout(
      () => this.pause(place),
      Math.max(0, this.pauseMs - place.idleMs)
    );
    const relieve = setTimeout(
      () => this.relieve(),
      Math.max(0, this.maxIdleMs - place.allIdleMs)
    );
    let silence: ReturnType<typeof setTimeout> | undefined;
    let done: () => void;
    let gone: () => void;
    const since = Date.now();
    place.idleSince = since;
    try {
      await new Promise<void>((resolve, reject) => {
        done = resolve;
        gone = () => reject(new ClientGoneError());
        place.letGo = () => {
          place.leaving = true;
          gone();
        };
        silence = setTimeout(gone, this.silenceMs);
        this.idle.add(place);
        res.once(event, done);
        res.once('close', gone);
      });
    } finally {
      this.idle.delete(place);
      place.idleMs += Date.now() - since;
      place.allIdleMs += Date.now() - since;
      clearTimeout(pause);
      clearTimeout(relieve);
      clearTimeout(silence);
      res.off(event, done!);
      res.off('close', gone!);
    }
    if (place.paused) await this.goOn(res, place);
  }

  private pause(place: Place) {
    place.paused = true;
    this.paused++;
    this.stopReading(place.address);
    this.admit();
  }

  private async goOn(res: Response, place: Place) {
    const resume = () => {
      this.startReading(place.address);
      place.paused = false;
      this.paused--;
      place.sent = 0;
      place.idleMs = 0;
    };
    if (this.canRead(place.address)) resume();
    else if (!(await this.inQueue(res, place.address, true, resume))) {
      throw new ClientGoneError();
    }
  }

  // Long and fast downloads must not keep a client waiting that came back: they
  // take turns
  private async giveTurn(res: Response, place: Place) {
    place.sent = 0;
    place.idleMs = 0;
    if (!this.queue.some(({ resumes }) => resumes)) return;
    place.paused = true;
    this.paused++;
    this.stopReading(place.address);
    const turn = this.inQueue(res, place.address, true, () => {
      this.startReading(place.address);
      place.paused = false;
      this.paused--;
    });
    this.admit();
    if (!(await turn)) throw new ClientGoneError();
  }
}
