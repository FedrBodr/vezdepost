import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  onObjectFailure,
  onObjectRead,
  onObjectRequest,
} from '@gitroom/helpers/utils/object.storage';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

const GB = 1024 ** 3;
const DAY_SECONDS = 24 * 60 * 60;
const MONTH_SECONDS = 40 * DAY_SECONDS;
// little is lost when the process is stopped in between
const FLUSH_MS = 1_000;

// Read by docs/server-scripts/ops-alerts.sh, and kept when Redis is emptied
export const OBJECT_READS_FILE = '/config/object-storage/reads.json';

const SERVED_LIMITS = {
  address: { variable: 'OBJECT_STORAGE_ADDRESS_DAILY_GB', limit: 10, unit: GB },
  file: { variable: 'OBJECT_STORAGE_FILE_DAILY_GB', limit: 20, unit: GB },
  requests: {
    variable: 'OBJECT_STORAGE_ADDRESS_DAILY_REQUESTS',
    limit: 10_000,
    unit: 1,
  },
} as const;
type Served = keyof typeof SERVED_LIMITS;

const setting = (variable: string, fallback: number) => {
  const value = Number(process.env[variable]);
  return value > 0 ? value : fallback;
};

// Redis waits for a lost connection forever, and nothing here is worth that. A
// command that was given up may still be done later: a counter can only get
// larger by it.
export const redisDeadline = {
  get ms() {
    return 2_000;
  },
};
export async function inTime<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Redis does not answer')),
          redisDeadline.ms
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const today = () => new Date().toISOString().slice(0, 10);
const thisMonth = () => today().slice(0, 7);
export const objectReadsKey = (period: string) =>
  `objectStorageReads:${period}`;

// The time limit is set after the counter and checked every time, so a counter
// without an end repairs itself
const increase = async (key: string, value: number, seconds: number) => {
  const total = await inTime(ioRedis.incrby(key, value));
  if ((await inTime(ioRedis.ttl(key))) < 0) {
    await inTime(ioRedis.expire(key, seconds));
  }
  return total;
};
const add = (period: string, value: number) =>
  increase(objectReadsKey(period), value, MONTH_SECONDS);

const pending = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | undefined;

// Nothing runs until something is read: without the storage there is no timer
const count = (period: string, value: number) => {
  pending.set(period, (pending.get(period) || 0) + value);
  timer ??= setTimeout(() => {
    flushObjectReads().catch((err) =>
      console.error('Could not count the reads of the object storage', err)
    );
  }, FLUSH_MS).unref();
};
onObjectRead((bytes) => {
  count(thisMonth(), bytes);
  count(today(), bytes);
});
onObjectRequest(() => count(`requests:${today()}`, 1));
onObjectFailure((status) => {
  count(`failures:${today()}`, 1);
  if (status === 401 || status === 403) count(`refused:${today()}`, 1);
});

export async function flushObjectReads() {
  clearTimeout(timer);
  timer = undefined;
  const counted = [...pending];
  pending.clear();
  const results = await Promise.allSettled(
    counted.map(([period, value]) => add(period, value))
  );
  const failed = results.flatMap((result, index) =>
    result.status === 'rejected' ? [{ result, entry: counted[index] }] : []
  );
  // next time
  for (const { entry } of failed) count(...entry);
  if (failed.length) throw failed[0].result.reason;
}

// Waited for a place in vain
export const countTurnedAway = () => count(`turnedAway:${today()}`, 1);

export const servedKey = (kind: Served, name: string) =>
  `objectStorageServed:${kind}:${name}`;
const servedLimit = (kind: Served) => {
  const { variable, limit, unit } = SERVED_LIMITS[kind];
  return setting(variable, limit) * unit;
};

// Counts for a day from the first read. Resolves to true once it is too much,
// and then the day starts again.
export async function countServed(
  kind: Served,
  name: string,
  value: number
): Promise<boolean> {
  const key = servedKey(kind, name);
  const limit = servedLimit(kind);
  const total = await increase(key, value, DAY_SECONDS);
  if (total <= limit) return false;
  if (total - value <= limit) {
    await inTime(ioRedis.expire(key, DAY_SECONDS));
    await add(`stopped:${today()}`, 1);
  }
  return true;
}

// 0 while it may read on
export async function secondsUntilServed(
  kind: Served,
  name: string
): Promise<number> {
  const key = servedKey(kind, name);
  const total = Number(await inTime(ioRedis.get(key))) || 0;
  if (total <= servedLimit(kind)) return 0;
  return Math.max(1, await inTime(ioRedis.ttl(key)));
}

// A file that was not there a moment ago is not asked for again for a minute
export const missingKey = (key: string) => `objectStorageMissing:${key}`;
export const isKnownMissing = async (key: string) =>
  !!(await inTime(ioRedis.get(missingKey(key))));
export const rememberMissing = (key: string) =>
  inTime(ioRedis.set(missingKey(key), 1, 'EX', 60));

type ObjectReads = {
  updatedAt: string;
  day: string;
  dayBytes: number;
  dayRequests: number;
  failures: number;
  refused: number;
  stopped: number;
  turnedAway: number;
  month: string;
  monthBytes: number;
  monthWarnBytes: number;
  monthLimitBytes: number;
};

// The larger of Redis and the file is right: the file knows what was counted
// before Redis was emptied. Only one process may do this, the backend: two of
// them would both add what is missing, and they would share the .tmp file.
async function larger(period: string, saved: unknown): Promise<number> {
  const counted =
    Number(await inTime(ioRedis.get(objectReadsKey(period)))) || 0;
  const missing = (Number(saved) || 0) - counted;
  return missing > 0 ? add(period, missing) : counted;
}

export async function syncObjectReads(file = OBJECT_READS_FILE) {
  try {
    const saved: Partial<ObjectReads> = await readFile(file, 'utf8')
      .then((text) => JSON.parse(text) || {})
      .catch(() => ({}));
    const day = today();
    const month = thisMonth();
    const sameDay: Partial<ObjectReads> = saved.day === day ? saved : {};
    const reads: ObjectReads = {
      updatedAt: new Date().toISOString(),
      day,
      dayBytes: await larger(day, sameDay.dayBytes),
      dayRequests: await larger(`requests:${day}`, sameDay.dayRequests),
      failures: await larger(`failures:${day}`, sameDay.failures),
      refused: await larger(`refused:${day}`, sameDay.refused),
      stopped: await larger(`stopped:${day}`, sameDay.stopped),
      turnedAway: await larger(`turnedAway:${day}`, sameDay.turnedAway),
      month,
      monthBytes: await larger(
        month,
        saved.month === month ? saved.monthBytes : 0
      ),
      monthWarnBytes: setting('OBJECT_STORAGE_MONTHLY_WARN_GB', 100) * GB,
      monthLimitBytes: setting('OBJECT_STORAGE_MONTHLY_READ_GB', 170) * GB,
    };
    await mkdir(dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(reads));
    await rename(`${file}.tmp`, file);
  } catch (err) {
    console.error('Could not save the reads of the object storage', err);
  }
}
