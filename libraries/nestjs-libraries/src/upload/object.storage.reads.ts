import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  onObjectFailure,
  onObjectRead,
} from '@gitroom/helpers/utils/object.storage';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

const GB = 1024 ** 3;
const DAY_SECONDS = 24 * 60 * 60;
const MONTH_SECONDS = 40 * DAY_SECONDS;
const FLUSH_MS = 10_000;

// Read by docs/server-scripts/ops-alerts.sh, and kept when Redis is emptied
export const OBJECT_READS_FILE = '/config/object-storage/reads.json';

const SERVED_LIMITS = {
  address: { variable: 'OBJECT_STORAGE_ADDRESS_DAILY_GB', fallback: 10 },
  file: { variable: 'OBJECT_STORAGE_FILE_DAILY_GB', fallback: 20 },
} as const;

const limitBytes = (variable: string, fallback: number) => {
  const value = Number(process.env[variable]);
  return (value > 0 ? value : fallback) * GB;
};

const today = () => new Date().toISOString().slice(0, 10);
const thisMonth = () => today().slice(0, 7);
export const objectReadsKey = (period: string) =>
  `objectStorageReads:${period}`;

const add = async (period: string, value: number) => {
  const key = objectReadsKey(period);
  const total = await ioRedis.incrby(key, value);
  await ioRedis.expire(key, MONTH_SECONDS);
  return total;
};

let pending = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

// Nothing runs until something is read: without the storage there is no timer
onObjectRead((bytes) => {
  pending += bytes;
  timer ??= setTimeout(() => {
    flushObjectReads().catch((err) =>
      console.error('Could not count the reads of the object storage', err)
    );
  }, FLUSH_MS).unref();
});

export async function flushObjectReads() {
  clearTimeout(timer);
  timer = undefined;
  const bytes = pending;
  pending = 0;
  if (!bytes) return;
  await add(thisMonth(), bytes);
  await add(today(), bytes);
}

onObjectFailure((status) => {
  const counters = ['failures'];
  if (status === 401 || status === 403) counters.push('refused');
  Promise.all(counters.map((name) => add(`${name}:${today()}`, 1))).catch(
    (err) =>
      console.error('Could not count the failures of the object storage', err)
  );
});

const servedKey = (kind: keyof typeof SERVED_LIMITS, name: string) =>
  `objectStorageServed:${kind}:${name}`;
const servedLimit = (kind: keyof typeof SERVED_LIMITS) =>
  limitBytes(SERVED_LIMITS[kind].variable, SERVED_LIMITS[kind].fallback);

// Counts for a day from the first read. Resolves to true once it is too much,
// and then the day starts again.
export async function countServedBytes(
  kind: keyof typeof SERVED_LIMITS,
  name: string,
  bytes: number
): Promise<boolean> {
  const key = servedKey(kind, name);
  const limit = servedLimit(kind);
  await ioRedis.set(key, 0, 'EX', DAY_SECONDS, 'NX');
  const total = await ioRedis.incrby(key, bytes);
  if (total <= limit) return false;
  if (total - bytes <= limit) {
    await ioRedis.expire(key, DAY_SECONDS);
    await add(`stopped:${today()}`, 1);
  }
  return true;
}

// 0 while it may read on
export async function secondsUntilServed(
  kind: keyof typeof SERVED_LIMITS,
  name: string
): Promise<number> {
  const key = servedKey(kind, name);
  const total = Number(await ioRedis.get(key)) || 0;
  if (total <= servedLimit(kind)) return 0;
  return Math.max(1, await ioRedis.ttl(key));
}

type ObjectReads = {
  updatedAt: string;
  day: string;
  dayBytes: number;
  failures: number;
  refused: number;
  stopped: number;
  month: string;
  monthBytes: number;
  monthLimitBytes: number;
};

// The larger of Redis and the file is right: the file knows what was counted
// before Redis was emptied
async function larger(period: string, saved: unknown): Promise<number> {
  const counted = Number(await ioRedis.get(objectReadsKey(period))) || 0;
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
      failures: await larger(`failures:${day}`, sameDay.failures),
      refused: await larger(`refused:${day}`, sameDay.refused),
      stopped: await larger(`stopped:${day}`, sameDay.stopped),
      month,
      monthBytes: await larger(
        month,
        saved.month === month ? saved.monthBytes : 0
      ),
      monthLimitBytes: limitBytes('OBJECT_STORAGE_MONTHLY_READ_GB', 170),
    };
    await mkdir(dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(reads));
    await rename(`${file}.tmp`, file);
  } catch (err) {
    console.error('Could not save the reads of the object storage', err);
  }
}
