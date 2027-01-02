import { createHash } from 'node:crypto';
import { constants, createWriteStream, Dirent } from 'node:fs';
import {
  FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  statfs,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { removeLocalUploadFile } from '@gitroom/helpers/utils/media.source';
import {
  describeObject,
  listObjects,
  ListedObject,
  objectStorageConfig,
  objectStorageKey,
  ObjectStorageUnavailableError,
  readObject,
  replaceObjectWithEmpty,
  storeNewObject,
} from '@gitroom/helpers/utils/object.storage';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { DELETE_OWN, RENEW_OWN } from '@gitroom/nestjs-libraries/upload/ffmpeg';
import { removedObjectKey } from '@gitroom/nestjs-libraries/upload/local.storage';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;

const DIRECTORY = '/config/object-storage';
const LOCK = 'objectStorageTransferLock';
const LOCK_TTL_MS = 30_000;
// Our Redis client waits for a lost connection forever
const REDIS_TIMEOUT_MS = 5_000;
// A file that is still being written is left for later
const QUIET_MS = 10 * MINUTE;
const PARALLEL_FILES = 4;
const BYTES_PER_SECOND = 4 * 1024 * 1024;
// A pass ends after this long and the next one goes on from there, so that the
// new files never wait for the end of a look at every day
const SLICE_MS = 4 * MINUTE;
// Nobody can upload more, and the time of a sending has to have a limit
const MAX_FILE_BYTES = GIB;
// Something is wrong with the day, the others may be fine
const FAILURES_IN_A_DAY = 8;
// Nothing was accepted from three days in a row: the storage is to blame. The
// last two days can fail forever, and the next one is still tried.
const FAILURES_IN_A_ROW = 3 * FAILURES_IN_A_DAY;
// The days with waiting files that one pass tries again
const RETRIED_DAYS = 5;
// No sending lasts that long: MAX_FILE_BYTES get 36 minutes
const REMOVAL_SETTLES_MS = HOUR;
const sendingTimeoutMs = (size: number) => 2 * MINUTE + Math.ceil(size / 512);

// What is published is looked at in the first days, and the disk is free
const KEEP_MS = 3 * DAY;
const KEEP_WITHOUT_SPACE_MS = HOUR;
const LITTLE_SPACE_BYTES = 5 * GIB;
// A deploy takes 8 GB for some minutes, that is not "little space"
const LITTLE_SPACE_MS = HOUR;
const SYNC_MARK_LIVES_MS = 3 * DAY;
// A big file that was on its way when the copy of the bucket began can have an
// earlier time and not be in the copy
const SYNC_MARGIN_MS = HOUR;

// The files of a post are brought to the disk this long before it goes out
const RETURN_BEFORE_MS = 3 * DAY;
// and as long after, as the sweep for missing posts looks back
const RETURN_LATE_MS = 2 * DAY;
// Every download is paid for
const RETURN_BROKEN_AGAIN_MS = 30 * MINUTE;
const RETURN_DAMAGED_AGAIN_MS = DAY;
const RETURN_FREE_BYTES = 10 * GIB;
const RETURN_ALL_FREE_BYTES = 15 * GIB;
// Inside of the uploads, or a file could not get its name in one step
const RETURNING = '.returning';

const ALERT_MISSING_MS = 30 * MINUTE;
const ALERT_SYNC_MS = 4 * DAY;
const ALERT_WAITING_MS = 2 * HOUR;
const ALERT_UNAVAILABLE_MS = 30 * MINUTE;
const ALERT_BUCKET_BYTES = 88 * GIB;
const ALERT_LARGE_BYTES = 16 * GIB;

// The trial files of the keys live here, no user has files of that day
const TRIAL_DAY = '2000/01/01';

export type TransferMode = {
  kind: 'off' | 'copy' | 'move';
  // one day, as its folder is called
  day?: string;
  olderThanDays?: number;
  invalid?: true;
};

// What the file /config/object-storage/mode says: a word, and below it one day
// or an age that narrow it down. Anything else is "off".
export function parseTransferMode(text: string): TransferMode {
  const [, kind, day, age] =
    /^(off|copy|move)(?:\n(?:(\d{4}-\d{2}-\d{2})|older-than=([1-9]\d{0,4})))?\s*$/.exec(
      text
    ) || [];
  if (!kind) return { kind: 'off', invalid: true };
  return {
    kind: kind as TransferMode['kind'],
    ...(day ? { day: day.replace(/-/g, '/') } : {}),
    ...(age ? { olderThanDays: +age } : {}),
  };
}

// When the last checked copy of the bucket began, from copy-synced.json. Whoever
// makes the copy writes the mark; a wrong one is the same as none. The script
// 59-object-storage-mode.sh has the same rules.
export function parseSyncMark(text: string, now: number): number | undefined {
  let mark: any;
  try {
    mark = JSON.parse(text);
  } catch {
    return undefined;
  }
  const at = Date.parse(mark?.startedAt);
  const isCount = (count: unknown) =>
    Number.isSafeInteger(count) && +count! > 0;
  return at &&
    // also turns away the 31st of February, which Date takes for March
    new Date(at).toISOString().replace('.000Z', 'Z') === mark.startedAt &&
    isCount(mark.files) &&
    isCount(mark.bytes) &&
    at <= now &&
    now - at <= SYNC_MARK_LIVES_MS
    ? at
    : undefined;
}

// A post that is going to be published, with everything that can name a file
export type QueuedPost = { id: string; publishAt: number; sources: string[] };

// Whatever the field and the way the address is written in it
const KEY_IN_TEXT = /(?:large\/)?\d{4}\/\d{2}\/\d{2}\/[\da-f]{32,}\.[a-z\d]+/g;
const keysIn = (text: string) =>
  text.replace(/%2F|\\\//gi, '/').match(KEY_IN_TEXT) ?? [];

type FolderReport = {
  // old enough to be in the storage, and not there yet
  waiting: number;
  oldestAt?: number;
  triedAt?: number;
  // not the same as in the storage; the names never leave the server
  mismatched: string[];
  // changed on the way, it stays here until somebody has looked at the file
  changed: string[];
  // empty in the storage, which means removed, and still on the disk
  halfRemoved: string[];
  // what the transfer does not take: neither an upload nor a MOV, or too big
  unknown: string[];
  // in the storage and older than three days: what "move" takes off the disk
  erasable: { files: number; bytes: number };
  // the same, but a post of the queue needs them here
  held: number;
};

// Survives a restart; everything in it can be found out again
type Status = {
  passAt?: string;
  mode?: TransferMode['kind'];
  modeText?: string;
  modeSince?: number;
  failingSince?: string;
  full?: {
    startedAt: number;
    finishedAt?: string;
    // the days still to be looked at, with the number of their files
    left: Array<[string, number]>;
    // how far the list of the bucket is read, and what was in it
    after?: string;
    seen: { files: number; bytes: number; largeBytes: number };
    // what it began with: when it changes, more files may leave the disk
    syncedAt?: number;
    littleSpace?: boolean;
  };
  folders: Record<string, FolderReport>;
  bucket?: { files: number; bytes: number; largeBytes: number; at: string };
  waiting?: number;
  oldestWaitingAt?: string;
  unchecked?: number;
  mismatched?: number;
  halfRemoved?: number;
  unknown?: number;
  // the files the owner was told about, at most once a day
  unknownTold?: { at: number; names: string[]; text: string };
  // the last valid mark of the copy of the bucket
  syncedAt?: string;
  littleSpaceSince?: number;
  queueUnknownSince?: number;
  // files of the nearest posts that are not on the disk, since when
  queueMissing?: Record<string, number>;
  // files that came broken, and when they may be downloaded again
  queueBroken?: Record<string, number>;
  // posts whose files were not brought back to keep some space
  returnsStopped?: number;
  postsWithoutFile?: string[];
  // what the transfer itself has read from the storage
  reads?: { day: string; dayBytes: number; month: string; monthBytes: number };
  // a text for the owner by the kind of trouble, see ops-alerts.sh
  alerts: Record<string, string>;
};

type Pass = {
  mode: TransferMode;
  status: Status;
  startedAt: number;
  signal: AbortSignal;
  // throws when the pass may not go on: asked before every step that matters
  proceed: () => Promise<void>;
  // the time is up and something has been done
  isOver: () => boolean;
  worked: number;
  taken: number;
  // files that were not taken since the last one that was
  failures: number;
  // the keys that posts need on the disk; undefined when the queue is not known
  queued?: Set<string>;
  // only in the mode "move", with a copy of the bucket and a known queue
  erase?: { syncedAt: number; keepMs: number };
};

type DiskFile = { name: string; key: string; size: number; mtimeMs: number };

// The mode has been changed, or somebody else has the lock
class PassStopped extends Error {}

// The object is not the file that was sent there
class DamagedObjectError extends Error {}

class RedisUnavailableError extends Error {}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const pacer = (bytesPerSecond: number) => {
  let freeAt = 0;
  return async (bytes: number) => {
    const now = Date.now();
    freeAt = Math.max(freeAt, now) + (bytes / bytesPerSecond) * 1000;
    if (freeAt - now > 20) await wait(freeAt - now);
  };
};

// One list of the whole bucket for all the days: the keys and the days have the
// same order. The next pass goes on after the last finished day.
class BucketWalk {
  private _objects: AsyncGenerator<ListedObject>;
  private _next?: ListedObject;

  constructor(private _full: NonNullable<Status['full']>, signal: AbortSignal) {
    this._objects = (async function* () {
      for await (const page of listObjects('', signal, _full.after)) {
        yield* page;
      }
    })();
  }

  private async until(last?: string) {
    const objects: ListedObject[] = [];
    for (;;) {
      this._next ??= (await this._objects.next()).value;
      if (!this._next || (last && this._next.key > last)) return objects;
      objects.push(this._next);
      this._next = undefined;
    }
  }

  private count(objects: Array<Pick<ListedObject, 'key' | 'size'>>) {
    const { seen } = this._full;
    for (const { key, size } of objects) {
      if (size) seen.files++;
      seen.bytes += size;
      if (key.startsWith('large/')) seen.largeBytes += size;
    }
  }

  /** The objects of the day; they and what was sent count once it is done. */
  async of(day: string) {
    // above every name of the day and below the next day
    const last = `${day}/~`;
    const objects = await this.until(last);
    return {
      objects: objects.filter(({ key }) => key.startsWith(`${day}/`)),
      done: (sent: DiskFile[]) => {
        this.count([...objects, ...sent]);
        this._full.after = last;
      },
    };
  }

  async finish() {
    this.count(await this.until());
  }
}

const folderOf = (at: number) => {
  const date = new Date(at);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('/');
};

const isMissing = (error: any) =>
  error?.code === 'ENOENT' || error?.code === 'ENOTDIR';

const readEntries = (path: string): Promise<Dirent[]> =>
  readdir(path, { withFileTypes: true }).catch((error) => {
    if (isMissing(error)) return [];
    throw error;
  });

/**
 * Brings the uploads from the disk to the object storage. One pass at a time
 * in the whole installation; but nothing depends on it: a copy never replaces
 * anything, and a file is emptied only when removeFile has marked it.
 */
export class ObjectStorageTransfer {
  private _directory: string;
  private _sliceMs: number;
  private _lockRenewMs: number;
  private _redisTimeoutMs: number;
  private _lockWaitMs: number;
  private _syncMarginMs: number;
  private _pace: (bytes: number) => Promise<void>;
  private _queue?: () => Promise<QueuedPost[]>;
  private _freeBytes: () => Promise<number>;
  // the days where everything was in place, by what was on the disk
  private _settled = new Map<string, string>();
  private _removalsChecked = new Map<string, number>();

  constructor({
    directory = DIRECTORY,
    bytesPerSecond = BYTES_PER_SECOND,
    sliceMs = SLICE_MS,
    lockRenewMs = 5_000,
    redisTimeoutMs = REDIS_TIMEOUT_MS,
    lockWaitMs = 10 * MINUTE,
    syncMarginMs = SYNC_MARGIN_MS,
    queue,
    freeBytes = async () => {
      const { bavail, bsize } = await statfs(process.env.UPLOAD_DIRECTORY!);
      return bavail * bsize;
    },
  }: {
    directory?: string;
    bytesPerSecond?: number;
    sliceMs?: number;
    lockRenewMs?: number;
    redisTimeoutMs?: number;
    lockWaitMs?: number;
    syncMarginMs?: number;
    // without it nothing leaves the disk
    queue?: () => Promise<QueuedPost[]>;
    freeBytes?: () => Promise<number>;
  } = {}) {
    this._directory = directory;
    this._sliceMs = sliceMs;
    this._lockRenewMs = lockRenewMs;
    this._redisTimeoutMs = redisTimeoutMs;
    this._lockWaitMs = lockWaitMs;
    this._syncMarginMs = syncMarginMs;
    this._queue = queue;
    this._freeBytes = freeBytes;
    this._pace = pacer(bytesPerSecond);
  }

  /** More: there is work left, the next pass should not wait. */
  async run(): Promise<{ more: boolean }> {
    if (!objectStorageConfig() || !process.env.UPLOAD_DIRECTORY) {
      return { more: false };
    }
    const modeText = await this.readModeText();
    if (modeText === undefined) {
      return { more: false };
    }

    const token = await this.acquireLock();
    return token
      ? this.withLock(token, (signal) => this.pass(modeText, signal))
      : { more: false };
  }

  private async acquireLock() {
    const token = `transfer:${makeId(10)}`;
    return (await this.redis(ioRedis.set(LOCK, token, 'PX', LOCK_TTL_MS, 'NX')))
      ? token
      : undefined;
  }

  private async withLock<T>(
    token: string,
    job: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const controller = new AbortController();
    const stop = (reason: string) => {
      if (controller.signal.aborted) return;
      console.error(`The transfer of the uploads stops: ${reason}`);
      controller.abort();
    };
    let renewedAt = Date.now();
    const timer = setInterval(async () => {
      const startedAt = Date.now();
      // Redis is out of reach for so long that somebody else may have the lock
      if (startedAt - renewedAt > LOCK_TTL_MS - this._lockRenewMs) {
        stop('Redis does not answer');
      }
      try {
        if (
          (await this.redis(
            ioRedis.eval(RENEW_OWN, 1, LOCK, token, LOCK_TTL_MS)
          )) === 1
        ) {
          renewedAt = startedAt;
        } else {
          stop('another one has its lock');
        }
      } catch {
        // the next attempt is soon
      }
    }, this._lockRenewMs);
    try {
      return await job(controller.signal);
    } finally {
      clearInterval(timer);
      // an unreleased lock expires by itself
      await this.redis(ioRedis.eval(DELETE_OWN, 1, LOCK, token)).catch(
        () => undefined
      );
    }
  }

  // Without an answer nobody knows what is removed, so the pass has to stop
  private async redis<T>(answer: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        answer,
        new Promise<never>((_, reject) => {
          timer = setTimeout(reject, this._redisTimeoutMs);
        }),
      ]);
    } catch {
      throw new RedisUnavailableError('Redis does not answer');
    } finally {
      clearTimeout(timer);
    }
  }

  private async readModeText() {
    try {
      return await readFile(join(this._directory, 'mode'), 'utf8');
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  private async pass(modeText: string, signal: AbortSignal) {
    const startedAt = Date.now();
    const mode = parseTransferMode(modeText);
    const status = await this.readStatus();
    // a file waits since the transfer is on, whatever else changes in the mode
    if (!status.mode || status.mode === 'off') status.modeSince = startedAt;
    if (status.modeText !== modeText) {
      status.modeText = modeText;
      delete status.full;
      this._settled.clear();
    }
    status.mode = mode.kind;

    const pass: Pass = {
      mode,
      status,
      startedAt,
      signal,
      worked: 0,
      taken: 0,
      failures: 0,
      proceed: async () => {
        if (signal.aborted || (await this.readModeText()) !== modeText) {
          throw new PassStopped();
        }
      },
      isOver: () => pass.worked > 0 && Date.now() - startedAt >= this._sliceMs,
    };

    let more = false;
    try {
      const returnsFinished = await this.finishReturns();
      const finished =
        (await this.finishRemovals(pass.proceed)) && returnsFinished;
      if (mode.kind !== 'off') {
        await this.prepareErasing(pass);
        const posts = await this.readQueue(pass);
        if (posts) await this.returnQueued(pass, posts);
        more = await this.copyAll(pass);
      }
      if (finished) delete status.failingSince;
      else status.failingSince ||= new Date(startedAt).toISOString();
    } catch (error) {
      if (signal.aborted) return { more: false };
      if (error instanceof PassStopped) {
        more = true;
      } else if (
        error instanceof ObjectStorageUnavailableError ||
        error instanceof RedisUnavailableError
      ) {
        console.error(`Uploads are not copied: ${error.message}`);
        status.failingSince ||= new Date(startedAt).toISOString();
      } else {
        throw error;
      }
    }
    if (signal.aborted) return { more: false };
    await this.writeStatus(status, mode);
    return { more };
  }

  private async readNote(name: string) {
    return readFile(join(this._directory, name), 'utf8').catch((error) => {
      if (isMissing(error)) return '';
      throw error;
    });
  }

  private async prepareErasing(pass: Pass) {
    const { mode, status, startedAt } = pass;
    if ((await this._freeBytes()) >= LITTLE_SPACE_BYTES) {
      delete status.littleSpaceSince;
    } else {
      status.littleSpaceSince ??= startedAt;
    }
    const syncedAt = parseSyncMark(
      await this.readNote('copy-synced.json'),
      startedAt
    );
    if (syncedAt) status.syncedAt = new Date(syncedAt).toISOString();
    if (mode.kind !== 'move') return;

    // from now on "not on the disk" says nothing about a file, for good
    if (!(await this.readNote('moved-at'))) {
      await this.writeNote('moved-at', new Date(startedAt).toISOString());
    }
    if (syncedAt) {
      pass.erase = {
        syncedAt,
        keepMs: this.isLittleSpace(status, startedAt)
          ? KEEP_WITHOUT_SPACE_MS
          : KEEP_MS,
      };
    }
  }

  private isLittleSpace({ littleSpaceSince }: Status, now: number) {
    return !!littleSpaceSince && now - littleSpaceSince > LITTLE_SPACE_MS;
  }

  private async readQueue(pass: Pass): Promise<QueuedPost[] | undefined> {
    const { status, startedAt } = pass;
    try {
      const posts = await this._queue?.();
      if (!posts) {
        delete pass.erase;
        return undefined;
      }
      delete status.queueUnknownSince;
      pass.queued = new Set(
        posts.flatMap(({ sources }) => sources.flatMap(keysIn))
      );
      return posts;
    } catch (error: any) {
      console.error(
        `The queue is not known to the transfer: ${error?.code || error?.name}`
      );
      status.queueUnknownSince ??= startedAt;
      delete pass.erase;
      return undefined;
    }
  }

  // A copy that was on its way when the file was removed can land on top of the
  // empty object, and the process that sent it may be gone
  private async finishRemovals(proceed: () => Promise<void>): Promise<boolean> {
    let failures = 0;
    const prefix = removedObjectKey('');
    const keys = new Set<string>();
    let cursor = '0';
    do {
      const [next, page] = await this.redis(
        ioRedis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 1000)
      );
      cursor = next;
      page.forEach((name) => keys.add(name.slice(prefix.length)));
    } while (cursor !== '0');

    for (const key of this._removalsChecked.keys()) {
      if (!keys.has(key)) this._removalsChecked.delete(key);
    }
    await this.inParallel([...keys], async (key) => {
      const removedAt = await this.removedAt(key);
      const checkedAt = this._removalsChecked.get(key);
      if (!removedAt || checkedAt! - removedAt > REMOVAL_SETTLES_MS) return;
      await proceed();
      const now = Date.now();
      try {
        const object = await describeObject(key);
        if (object?.size && !this.isRestored(object, removedAt)) {
          await replaceObjectWithEmpty(key);
        }
        this._removalsChecked.set(key, now);
      } catch (error) {
        // the next pass tries it again; one file does not stop the others
        if (
          !(error instanceof ObjectStorageUnavailableError) ||
          ++failures >= FAILURES_IN_A_DAY
        ) {
          throw error;
        }
      }
    });
    return !failures;
  }

  // restore-object has brought it back after the removal
  private isRestored(
    object: NonNullable<Awaited<ReturnType<typeof describeObject>>>,
    removedAt: number
  ) {
    return (
      !!object.metadata['restored-at'] && object.storedAt + MINUTE >= removedAt
    );
  }

  // Removed is what removeFile has emptied or marked. An object that is not
  // there at all is not: it says nothing about the file on the disk.
  private async findObject(key: string): Promise<{
    removed: boolean;
    object?: NonNullable<Awaited<ReturnType<typeof describeObject>>>;
  }> {
    const object = await describeObject(key);
    if (object?.size === 0) return { removed: true };
    const removedAt = await this.removedAt(key);
    if (removedAt && !(object && this.isRestored(object, removedAt))) {
      return { removed: true };
    }
    return { removed: false, object };
  }

  private async removedAt(key: string): Promise<number | undefined> {
    const at = await this.redis(ioRedis.get(removedObjectKey(key)));
    return at ? Number(at) || Date.now() : undefined;
  }

  private async readReturning(): Promise<string[]> {
    try {
      const keys = JSON.parse(await this.readNote('returning.json'));
      return Array.isArray(keys) ? keys : [];
    } catch (error) {
      if (error instanceof SyntaxError) return [];
      throw error;
    }
  }

  // A pass died between giving a file its name and making sure that nobody has
  // removed it meanwhile. Done in the mode "off" too.
  private async finishReturns(): Promise<boolean> {
    const keys = await this.readReturning();
    const unknown: string[] = [];
    for (const key of keys) {
      if (objectStorageKey(this.pathOf(key)) !== key) continue;
      try {
        if ((await this.findObject(key)).removed) {
          await removeLocalUploadFile(this.pathOf(key));
        }
      } catch (error) {
        if (!(error instanceof ObjectStorageUnavailableError)) throw error;
        unknown.push(key);
      }
    }
    if (keys.length) await this.writeNote('returning.json', unknown);

    const drafts = this.pathOf(RETURNING);
    for (const { name } of await readEntries(drafts)) {
      const { mtimeMs } = await lstat(join(drafts, name));
      if (Date.now() - mtimeMs > HOUR) await rm(join(drafts, name));
    }
    return !unknown.length;
  }

  // Brings a file from the storage to the disk. The file gets its name only as
  // a whole, and a removal at any moment wins: removeFile empties the object
  // and then looks at the disk once more, and we look at the object once more.
  private async bringBack(
    key: string,
    signal: AbortSignal,
    count: (bytes: number) => void
  ): Promise<'returned' | 'removed'> {
    const { object } = await this.findObject(key);
    if (!object) return 'removed';

    const draft = join(this.pathOf(RETURNING), makeId(20));
    await mkdir(dirname(draft), { recursive: true });
    try {
      const sha256 = createHash('sha256');
      const { _pace: pace } = this;
      await pipeline(async function* () {
        const source = readObject(key, sendingTimeoutMs(object.size), signal);
        for await (const chunk of source) {
          await pace(chunk.length);
          count(chunk.length);
          sha256.update(chunk);
          yield chunk;
        }
      }, createWriteStream(draft, { flags: 'wx' }));
      if (sha256.digest('hex') !== object.metadata.sha256) {
        throw new DamagedObjectError();
      }
      // its own age: it leaves the disk again once no post needs it
      const at =
        Number(object.metadata.mtime) || Date.now() / 1000 - 4 * 86_400;
      await utimes(draft, at, at);

      if ((await this.findObject(key)).removed) return 'removed';
      await this.noteReturning((keys) => [...keys, key]);
      await mkdir(dirname(this.pathOf(key)), { recursive: true });
      await rename(draft, this.pathOf(key));
      const { removed } = await this.findObject(key);
      if (removed) await removeLocalUploadFile(this.pathOf(key));
      await this.noteReturning((keys) => keys.filter((name) => name !== key));
      return removed ? 'removed' : 'returned';
    } finally {
      await rm(draft, { force: true });
    }
  }

  // Several files can be on their way
  private _noting: Promise<unknown> = Promise.resolve();
  private noteReturning(change: (keys: string[]) => string[]) {
    const noted = this._noting.then(async () =>
      this.writeNote('returning.json', change(await this.readReturning()))
    );
    this._noting = noted.catch(() => undefined);
    return noted;
  }

  private isOnDisk(key: string) {
    return lstat(this.pathOf(key)).then(
      () => true,
      (error) => {
        if (isMissing(error)) return false;
        throw error;
      }
    );
  }

  // The files of the next posts have to be here: then a post goes out whatever
  // happens to the storage, also where the platform downloads the file itself
  private async returnQueued(pass: Pass, posts: QueuedPost[]) {
    const { status, startedAt, signal } = pass;
    const needed = new Map<string, string[]>();
    for (const post of [...posts].sort((a, b) => a.publishAt - b.publishAt)) {
      const left = post.publishAt - startedAt;
      if (left > RETURN_BEFORE_MS || left < -RETURN_LATE_MS) continue;
      for (const key of new Set(post.sources.flatMap(keysIn))) {
        // the big videos are not meant for the disk
        if (
          key.startsWith('large/') ||
          objectStorageKey(this.pathOf(key)) !== key ||
          (await this.isOnDisk(key))
        ) {
          continue;
        }
        needed.set(key, [...(needed.get(key) ?? []), post.id]);
      }
    }

    const before = status.queueMissing ?? {};
    const missing: Record<string, number> = {};
    for (const key of needed.keys()) missing[key] = before[key] ?? startedAt;
    status.queueMissing = missing;
    status.returnsStopped = 0;
    const withoutFile = new Set<string>();
    const stopped = new Set<string>();
    const broken = Object.fromEntries(
      Object.entries(status.queueBroken ?? {}).filter(
        ([key, until]) => needed.has(key) && until > startedAt
      )
    );
    status.queueBroken = broken;
    let failures = 0;
    for (const [key, ids] of needed) {
      if (broken[key] || failures >= FAILURES_IN_A_DAY) continue;
      if (stopped.size || pass.isOver()) {
        if (stopped.size) ids.forEach((id) => stopped.add(id));
        continue;
      }
      await pass.proceed();
      let read = 0;
      try {
        const { object } = await this.findObject(key);
        if (!object) {
          ids.forEach((id) => withoutFile.add(id));
          delete missing[key];
          continue;
        }
        if ((await this._freeBytes()) - object.size < RETURN_FREE_BYTES) {
          ids.forEach((id) => stopped.add(id));
          continue;
        }
        pass.worked++;
        const outcome = await this.bringBack(key, signal, (bytes) => {
          read += bytes;
          this.countRead(status, bytes);
        });
        failures = 0;
        if (outcome === 'removed') ids.forEach((id) => withoutFile.add(id));
        delete missing[key];
      } catch (error) {
        if (signal.aborted) throw new PassStopped();
        // the alert about a missing file tells the rest
        if (error instanceof DamagedObjectError) {
          broken[key] = startedAt + RETURN_DAMAGED_AGAIN_MS;
        } else if (error instanceof ObjectStorageUnavailableError) {
          failures++;
          if (read) broken[key] = startedAt + RETURN_BROKEN_AGAIN_MS;
        } else {
          throw error;
        }
      }
    }
    status.postsWithoutFile = [...withoutFile];
    status.returnsStopped = stopped.size;
  }

  private countRead(status: Status, bytes: number) {
    const day = new Date().toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const { reads } = status;
    status.reads = {
      day,
      dayBytes: (reads?.day === day ? reads.dayBytes : 0) + bytes,
      month,
      monthBytes: (reads?.month === month ? reads.monthBytes : 0) + bytes,
    };
  }

  /**
   * Brings every file that is only in the storage back to the disk, for
   * 60-return-uploads-to-disk.sh. Only in the mode "off", or the next pass
   * would take them away again.
   */
  async returnAll(
    apply: boolean,
    tell: (returned: number) => void = () => undefined
  ) {
    const modeText = await this.readModeText();
    if (modeText === undefined || parseTransferMode(modeText).kind !== 'off') {
      throw new Error('The mode has to be "off"');
    }
    const deadline = Date.now() + this._lockWaitMs;
    let token = await this.acquireLock();
    while (!token && Date.now() < deadline) {
      await wait(Math.min(5_000, this._lockWaitMs));
      token = await this.acquireLock();
    }
    if (!token) throw new Error('A pass of the transfer is still running');

    return this.withLock(token, async (signal) => {
      await this.finishReturns();
      const missing: ListedObject[] = [];
      for await (const page of listObjects('', signal)) {
        for (const object of page) {
          if (
            object.size &&
            !object.key.startsWith('large/') &&
            !object.key.startsWith(`${TRIAL_DAY}/`) &&
            objectStorageKey(this.pathOf(object.key)) === object.key &&
            !(await this.isOnDisk(object.key))
          ) {
            missing.push(object);
          }
        }
      }
      const bytes = missing.reduce((all, { size }) => all + size, 0);
      const free = await this._freeBytes();
      const result = {
        missing: missing.length,
        bytes,
        free,
        // all of them or none: a half of the files on the disk helps nobody
        noSpace: free - bytes < RETURN_ALL_FREE_BYTES,
        returned: 0,
        removed: 0,
        failed: 0,
      };
      if (!apply || result.noSpace) return result;

      await this.inParallel(missing, async ({ key, size }) => {
        if (signal.aborted || (await this.readModeText()) !== modeText) {
          throw new Error('The mode was changed, or the lock is lost');
        }
        // somebody else uses the disk too
        if ((await this._freeBytes()) - size < RETURN_ALL_FREE_BYTES) {
          result.noSpace = true;
          return;
        }
        try {
          result[await this.bringBack(key, signal, () => undefined)]++;
        } catch (error) {
          if (
            !(error instanceof DamagedObjectError) &&
            !(error instanceof ObjectStorageUnavailableError)
          ) {
            throw error;
          }
          result.failed++;
        }
        tell(result.returned);
      });
      return result;
    });
  }

  /** True when there is work left for the next pass. */
  private async copyAll(pass: Pass): Promise<boolean> {
    const { mode, status, startedAt, signal } = pass;
    // one day is copied only in the mode "copy", "move" narrows the erasing
    const onlyDay = mode.kind === 'copy' ? mode.day : undefined;
    for (const [day, report] of Object.entries(status.folders)) {
      if (onlyDay && day !== onlyDay) {
        report.waiting = 0;
        delete report.oldestAt;
      }
    }
    const visit = async (day: string, list?: BucketWalk) => {
      const { report, complete } = await this.copyDay(
        day,
        status.folders[day],
        pass,
        list
      );
      if (report) status.folders[day] = report;
      else delete status.folders[day];
      return complete;
    };
    const giveUp = () => {
      if (pass.failures >= FAILURES_IN_A_ROW) {
        throw new ObjectStorageUnavailableError('nothing is accepted');
      }
    };

    for (const day of [folderOf(startedAt), folderOf(startedAt - DAY)]) {
      if (pass.isOver()) return true;
      if ((!onlyDay || day === onlyDay) && !(await visit(day))) return true;
    }

    const syncedAt = pass.erase?.syncedAt;
    const littleSpace = this.isLittleSpace(status, startedAt);
    if (
      !status.full ||
      startedAt - status.full.startedAt >= DAY ||
      (syncedAt && syncedAt !== status.full.syncedAt) ||
      (littleSpace && !status.full.littleSpace)
    ) {
      const days = await this.listDays();
      const left: Array<[string, number]> = [];
      for (const day of onlyDay ? [onlyDay] : days) {
        left.push([day, (await readEntries(this.pathOf(day))).length]);
      }
      status.full = {
        startedAt,
        left,
        seen: { files: 0, bytes: 0, largeBytes: 0 },
        syncedAt,
        littleSpace,
      };
      for (const day of Object.keys(status.folders)) {
        if (!days.includes(day)) delete status.folders[day];
      }
    }
    const { full } = status;
    if (!full.finishedAt) {
      const walk = new BucketWalk(full, signal);
      while (full.left.length) {
        if (pass.isOver()) return true;
        if (!(await visit(full.left[0][0], walk))) return true;
        full.left.shift();
        giveUp();
      }
      await walk.finish();
      const at = new Date().toISOString();
      status.bucket = { ...full.seen, at };
      full.finishedAt = at;
    }

    // the one that was tried longest ago first
    const waiting = Object.entries(status.folders)
      .filter(([, report]) => report.waiting && report.triedAt !== startedAt)
      .sort(([, a], [, b]) => (a.triedAt ?? 0) - (b.triedAt ?? 0));
    const taken = pass.taken;
    for (const [day] of waiting.slice(0, RETRIED_DAYS)) {
      if (pass.isOver()) return true;
      if (!(await visit(day))) return true;
      giveUp();
    }
    // the storage takes files again: the other days need not wait for a pause
    return waiting.length > RETRIED_DAYS && pass.taken > taken;
  }

  private pathOf(key: string) {
    return join(process.env.UPLOAD_DIRECTORY!, key);
  }

  private async listDays(): Promise<string[]> {
    const inside = async (path: string, name: RegExp) =>
      (await readEntries(this.pathOf(path)))
        .filter((entry) => entry.isDirectory() && name.test(entry.name))
        .map((entry) => (path ? `${path}/${entry.name}` : entry.name))
        .sort();
    const days: string[] = [];
    for (const year of await inside('', /^\d{4}$/)) {
      for (const month of await inside(year, /^\d{2}$/)) {
        days.push(...(await inside(month, /^\d{2}$/)));
      }
    }
    return days.filter((day) => day !== TRIAL_DAY);
  }

  // No report when there is nothing to tell about the day; not complete when the
  // time was up before the last file
  private async copyDay(
    day: string,
    before: FolderReport | undefined,
    pass: Pass,
    walk?: BucketWalk
  ): Promise<{ report?: FolderReport; complete: boolean }> {
    const { mode, signal } = pass;
    const report: FolderReport = {
      waiting: 0,
      mismatched: [],
      changed: [],
      halfRemoved: [],
      unknown: [],
      erasable: { files: 0, bytes: 0 },
      held: 0,
      triedAt: pass.startedAt,
    };
    const now = Date.now();
    const files: DiskFile[] = [];
    for (const entry of await readEntries(this.pathOf(day))) {
      const key = objectStorageKey(this.pathOf(`${day}/${entry.name}`));
      // the raw material of the converter, which also removes it
      if (/\.mov$/i.test(entry.name)) continue;
      const details = await lstat(this.pathOf(`${day}/${entry.name}`)).catch(
        (error) => {
          if (isMissing(error)) return undefined;
          throw error;
        }
      );
      if (!details) continue;
      const { size, mtimeMs } = details;
      // an empty object would mean that the file is removed
      if (
        !key ||
        !details.isFile() ||
        !size ||
        size > MAX_FILE_BYTES ||
        mtimeMs > now + MINUTE
      ) {
        report.unknown.push(entry.name);
      } else {
        files.push({ name: entry.name, key, size, mtimeMs });
      }
    }

    const due = files.filter(
      ({ mtimeMs }) =>
        now - mtimeMs >= QUIET_MS &&
        (mode.kind !== 'copy' ||
          !mode.olderThanDays ||
          now - mtimeMs >= mode.olderThanDays * DAY)
    );
    const signature = createHash('sha256')
      .update(JSON.stringify(due.map((file) => Object.values(file))))
      .digest('hex');
    // without space the files leave the disk every hour, not once a day
    if (
      !walk &&
      pass.erase?.keepMs !== KEEP_WITHOUT_SPACE_MS &&
      this._settled.get(day) === signature
    ) {
      return { report: before, complete: true };
    }
    this._settled.delete(day);

    // until the file is gone or somebody has looked at it
    const changed = new Set(
      files
        .map(({ name }) => name)
        .filter((name) => before?.changed.includes(name))
    );
    const objects = new Map<string, ListedObject>();
    const listed = await walk?.of(day);
    listed?.objects.forEach((object) => objects.set(object.key, object));
    if (!walk && due.length) {
      for await (const page of listObjects(`${day}/`, signal)) {
        page.forEach((object) => objects.set(object.key, object));
      }
    }

    const sent: DiskFile[] = [];
    let settled = true;
    let complete = true;
    let failures = 0;
    const waits = (file: DiskFile) => {
      settled = false;
      report.waiting++;
      report.oldestAt = Math.min(report.oldestAt ?? Infinity, file.mtimeMs);
    };
    const taken = () => {
      failures = 0;
      pass.failures = 0;
      pass.taken++;
    };
    const failed = (error: any) => {
      if (signal.aborted) throw new PassStopped();
      if (error instanceof ObjectStorageUnavailableError) {
        failures++;
        pass.failures++;
      } else if (!error?.syscall) {
        throw error;
      }
    };
    await this.inParallel(due, async (file) => {
      if (pass.isOver()) {
        complete = false;
        return;
      }
      const object = objects.get(file.key);
      if (changed.has(file.name)) return;
      if (object?.size === file.size) {
        const age = now - file.mtimeMs;
        const held = !!pass.queued?.has(file.key);
        if (
          pass.erase &&
          !held &&
          age >= pass.erase.keepMs &&
          (!mode.day || mode.day === day) &&
          (!mode.olderThanDays || age >= mode.olderThanDays * DAY) &&
          this.isInCopy(object.storedAt, pass.erase.syncedAt) &&
          failures < FAILURES_IN_A_DAY
        ) {
          await pass.proceed();
          pass.worked++;
          try {
            const outcome = await this.eraseFile(
              file,
              pass,
              pass.erase.syncedAt
            );
            taken();
            if (outcome === 'changed') changed.add(file.name);
            if (outcome !== 'kept') return;
          } catch (error) {
            if (error instanceof PassStopped) throw error;
            failed(error);
          }
        }
        if (age >= KEEP_MS) {
          if (held) {
            report.held++;
          } else {
            report.erasable.files++;
            report.erasable.bytes += file.size;
          }
        }
        return;
      }
      const removedAt = await this.removedAt(file.key);
      if (removedAt || object?.size === 0) {
        settled = false;
        // removeFile may be in the middle of it, or be called again
        if (!removedAt || now - removedAt > REMOVAL_SETTLES_MS) {
          report.halfRemoved.push(file.name);
        }
        return;
      }
      if (object) {
        settled = false;
        report.mismatched.push(file.name);
        return;
      }

      if (failures >= FAILURES_IN_A_DAY) return waits(file);
      await pass.proceed();
      pass.worked++;
      try {
        const outcome = await this.copyFile(file, signal);
        taken();
        if (outcome === 'changed') changed.add(file.name);
        if (outcome !== 'taken') {
          sent.push(file);
          return;
        }
      } catch (error) {
        if (isMissing(error)) return;
        failed(error);
      }
      waits(file);
    });
    report.changed = [...changed];

    if (complete) {
      listed?.done(sent);
      if (settled) this._settled.set(day, signature);
    }
    return {
      report:
        report.waiting ||
        report.unknown.length ||
        report.mismatched.length ||
        report.changed.length ||
        report.halfRemoved.length ||
        report.erasable.files ||
        report.held
          ? report
          : undefined,
      complete,
    };
  }

  private isInCopy(storedAt: number, syncedAt: number) {
    return storedAt + this._syncMarginMs < syncedAt;
  }

  // The one place where a file leaves the disk for being in the storage: only
  // after all of it was read from there and is the same as here right now
  private async eraseFile(
    { key, size, mtimeMs }: DiskFile,
    pass: Pass,
    syncedAt: number
  ): Promise<'erased' | 'changed' | 'kept'> {
    // removeFile is at work, it does the rest
    if (await this.removedAt(key)) return 'kept';
    const path = this.pathOf(key);
    const there = createHash('sha256');
    let storedAt = Infinity;
    for await (const chunk of readObject(
      key,
      sendingTimeoutMs(size),
      pass.signal,
      (at) => {
        storedAt = at;
      }
    )) {
      await this._pace(chunk.length);
      this.countRead(pass.status, chunk.length);
      there.update(chunk);
    }
    // the list it was chosen by can be older than the object
    if (!this.isInCopy(storedAt, syncedAt)) return 'kept';
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const here = createHash('sha256');
      for await (const chunk of this.read(handle)) here.update(chunk);
      const now = await handle.stat();
      if (
        here.digest('hex') !== there.digest('hex') ||
        now.size !== size ||
        now.mtimeMs !== mtimeMs
      ) {
        return 'changed';
      }
    } finally {
      await handle.close();
    }
    await pass.proceed();
    await removeLocalUploadFile(path);
    return 'erased';
  }

  private async inParallel<T>(items: T[], work: (item: T) => Promise<void>) {
    const queue = items[Symbol.iterator]();
    let failed = false;
    const results = await Promise.allSettled(
      Array.from({ length: PARALLEL_FILES }, async () => {
        for (const item of queue) {
          if (failed) return;
          try {
            await work(item);
          } catch (error) {
            failed = true;
            throw error;
          }
        }
      })
    );
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }
  }

  private async *read(handle: FileHandle) {
    for await (const chunk of handle.createReadStream({
      start: 0,
      autoClose: false,
    })) {
      yield chunk as Buffer;
    }
  }

  private async copyFile(
    { key, size, mtimeMs }: DiskFile,
    signal: AbortSignal
  ): Promise<'stored' | 'changed' | 'taken'> {
    const path = this.pathOf(key);
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const sha256 = createHash('sha256');
      const md5 = createHash('md5');
      for await (const chunk of this.read(handle)) {
        sha256.update(chunk);
        md5.update(chunk);
      }
      if (await this.removedAt(key)) return 'taken';

      const { read, _pace: pace } = this;
      const stored = await storeNewObject(
        key,
        Readable.from(
          (async function* () {
            for await (const chunk of read(handle)) {
              await pace(chunk.length);
              yield chunk;
            }
          })()
        ),
        {
          size,
          md5: md5.digest('base64'),
          sha256: sha256.digest('hex'),
          mtime: Math.floor(mtimeMs / 1000),
        },
        sendingTimeoutMs(size),
        signal
      );
      // what was there before is not ours to empty: finishRemovals looks at it
      if (!stored) return 'taken';
      if (await this.removedAt(key)) {
        await replaceObjectWithEmpty(key);
        return 'stored';
      }
      const after = await handle.stat();
      return after.size === size && after.mtimeMs === mtimeMs
        ? 'stored'
        : 'changed';
    } finally {
      await handle.close();
    }
  }

  private async readStatus(): Promise<Status> {
    try {
      const status = JSON.parse(
        await readFile(join(this._directory, 'status.json'), 'utf8')
      );
      if (status?.folders && status.alerts) return status;
    } catch (error) {
      if (!isMissing(error) && !(error instanceof SyntaxError)) throw error;
    }
    return { folders: {}, alerts: {} };
  }

  private async writeStatus(status: Status, mode: TransferMode) {
    const now = Date.now();
    const reports = Object.values(status.folders);
    const sum = (count: (report: FolderReport) => number) =>
      reports.reduce((all, report) => all + count(report), 0);

    status.passAt = new Date(now).toISOString();
    status.waiting = sum(({ waiting }) => waiting);
    status.unknown = sum(({ unknown }) => unknown.length);
    status.mismatched = sum(
      ({ mismatched, changed }) => mismatched.length + changed.length
    );
    status.halfRemoved = sum(({ halfRemoved }) => halfRemoved.length);
    status.unchecked = (status.full?.left ?? []).reduce(
      (all, [, files]) => all + files,
      0
    );
    const oldestAt = Math.min(
      ...reports.map((report) => report.oldestAt ?? Infinity)
    );
    status.oldestWaitingAt = Number.isFinite(oldestAt)
      ? new Date(oldestAt).toISOString()
      : undefined;

    const missing = Object.values(status.queueMissing ?? {});
    const alerts: Record<string, string | 0 | false | undefined> = {
      mode:
        mode.invalid &&
        'Перенос загрузок выключен: в файле режима непонятное значение',
      unavailable:
        status.failingSince &&
        now - Date.parse(status.failingSince) > ALERT_UNAVAILABLE_MS &&
        'Перенос загрузок не работает больше 30 минут: хранилище или Redis не отвечает либо отказывает. Новые файлы ждут на диске',
    };
    if (mode.kind !== 'off') {
      Object.assign(alerts, {
        // an old file begins to wait when it is first allowed to go
        waiting:
          Number.isFinite(oldestAt) &&
          now - Math.max(oldestAt, status.modeSince!) > ALERT_WAITING_MS &&
          `Загрузки ждут переноса в хранилище больше 2 часов: ${status.waiting}`,
        mismatched:
          status.mismatched &&
          `Загрузки на диске и в хранилище не совпадают: ${status.mismatched}. Сами не заменяем, имена в status.json`,
        halfRemoved:
          status.halfRemoved &&
          `Удаление не доведено до конца, файл остался на диске: ${status.halfRemoved}. Имена в status.json`,
        queue:
          status.queueUnknownSince &&
          now - status.queueUnknownSince > ALERT_UNAVAILABLE_MS &&
          'Перенос загрузок больше 30 минут не видит очередь постов: с диска ничего не стирается, файлы постов не возвращаются',
        missing:
          missing.some((since) => now - since > ALERT_MISSING_MS) &&
          `Файлы ближайших постов не на диске больше 30 минут: ${missing.length}. Посты выйдут, если ответит хранилище`,
        returns:
          status.returnsStopped &&
          `На диске мало места, файлы постов на него не возвращаются. Постов: ${status.returnsStopped}, они прочитают хранилище`,
        space:
          mode.kind === 'move' &&
          this.isLittleSpace(status, now) &&
          'На диске меньше 5 ГБ дольше часа: загрузки стираются с диска через час, если они есть в копии хранилища',
        synced:
          mode.kind === 'move' &&
          now -
            Math.max(
              Date.parse(status.syncedAt ?? '') || 0,
              status.modeSince!
            ) >=
            ALERT_SYNC_MS &&
          'Хранилище загрузок не копировали больше 4 дней: новое с диска не стирается',
        ...Object.fromEntries(
          (status.postsWithoutFile ?? []).map((id) => [
            `post:${id}`,
            `Пост ссылается на удалённый файл и не выйдет с ним: ${id}`,
          ])
        ),
        bucket:
          status.bucket &&
          status.bucket.bytes > ALERT_BUCKET_BYTES &&
          `В хранилище загрузок занято ${Math.round(
            status.bucket.bytes / GIB
          )} ГБ, это 80 % предела`,
        large:
          status.bucket &&
          status.bucket.largeBytes > ALERT_LARGE_BYTES &&
          `Большие видео в хранилище заняли ${Math.round(
            status.bucket.largeBytes / GIB
          )} ГБ, это 80 % предела`,
      });
    }
    if (mode.kind !== 'off') {
      this.tellAboutUnknown(status, now);
      if (status.unknown && status.unknownTold) {
        alerts[`unknown:${status.unknownTold.at}`] = status.unknownTold.text;
      }
    }
    status.alerts = Object.fromEntries(
      Object.entries(alerts).filter(([, text]) => text)
    ) as Record<string, string>;

    await this.writeNote('status.json', status);
  }

  // These files stay on the disk and nowhere else. A new one is worth a message,
  // but not more than one a day; the number is right once every day was seen.
  private tellAboutUnknown(status: Status, now: number) {
    const told = status.unknownTold;
    if (!status.full?.finishedAt || (told && now - told.at < DAY)) return;
    const names = Object.entries(status.folders).flatMap(([day, report]) =>
      report.unknown.map((name) => `${day}/${name}`)
    );
    const known = new Set(told?.names);
    if (names.every((name) => known.has(name))) return;
    status.unknownTold = {
      at: now,
      names,
      text: `Файлы, которые перенос не берёт, есть только на диске: ${names.length}. Имена в status.json`,
    };
  }

  // A reader never sees a half of it
  private async writeNote(name: string, value: unknown) {
    await mkdir(this._directory, { recursive: true });
    const draft = join(this._directory, `.${name}.${makeId(6)}`);
    try {
      await writeFile(
        draft,
        typeof value === 'string' ? value : JSON.stringify(value),
        { mode: 0o600 }
      );
      await rename(draft, join(this._directory, name));
    } finally {
      await rm(draft, { force: true });
    }
  }
}
