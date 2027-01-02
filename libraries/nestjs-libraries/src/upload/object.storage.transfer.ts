import { createHash } from 'node:crypto';
import { constants, Dirent } from 'node:fs';
import {
  FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  describeObject,
  listObjects,
  ListedObject,
  objectStorageConfig,
  objectStorageKey,
  ObjectStorageUnavailableError,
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
};

type DiskFile = { name: string; key: string; size: number; mtimeMs: number };

// The mode has been changed, or somebody else has the lock
class PassStopped extends Error {}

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
  private _pace: (bytes: number) => Promise<void>;
  // the days where everything was in place, by what was on the disk
  private _settled = new Map<string, string>();
  private _removalsChecked = new Map<string, number>();

  constructor({
    directory = DIRECTORY,
    bytesPerSecond = BYTES_PER_SECOND,
    sliceMs = SLICE_MS,
    lockRenewMs = 5_000,
    redisTimeoutMs = REDIS_TIMEOUT_MS,
  } = {}) {
    this._directory = directory;
    this._sliceMs = sliceMs;
    this._lockRenewMs = lockRenewMs;
    this._redisTimeoutMs = redisTimeoutMs;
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
      const finished = await this.finishRemovals(pass.proceed);
      if (mode.kind !== 'off') {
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

  private async removedAt(key: string): Promise<number | undefined> {
    const at = await this.redis(ioRedis.get(removedObjectKey(key)));
    return at ? Number(at) || Date.now() : undefined;
  }

  /** True when there is work left for the next pass. */
  private async copyAll(pass: Pass): Promise<boolean> {
    const { mode, status, startedAt, signal } = pass;
    // "move" copies every day, its second line is about the disk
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

    if (!status.full || startedAt - status.full.startedAt >= DAY) {
      const days = await this.listDays();
      const left: Array<[string, number]> = [];
      for (const day of onlyDay ? [onlyDay] : days) {
        left.push([day, (await readEntries(this.pathOf(day))).length]);
      }
      status.full = {
        startedAt,
        left,
        seen: { files: 0, bytes: 0, largeBytes: 0 },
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
    if (!walk && this._settled.get(day) === signature) {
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
      if (object?.size === file.size) return;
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
        report.halfRemoved.length
          ? report
          : undefined,
      complete,
    };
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
