import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import {
  reportObjectFailure,
  reportObjectRead,
  reportObjectRequest,
} from '@gitroom/helpers/utils/object.storage';
import {
  countServed,
  flushObjectReads,
  objectReadsKey,
  redisDeadline,
  secondsUntilServed,
  servedKey,
  syncObjectReads,
} from './object.storage.reads';

const GB = 1024 ** 3;

describe('bytes read from the object storage', () => {
  let directory: string;
  let file: string;
  const saved = () => JSON.parse(readFileSync(file, 'utf8'));

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'postiz-reads-'));
    file = join(directory, 'object-storage', 'reads.json');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-31T10:00:00Z'));
    for (const period of ['2027-01', '2027-01-31', '2027-02', '2027-02-01']) {
      for (const name of [
        '',
        'requests:',
        'failures:',
        'refused:',
        'stopped:',
      ]) {
        await ioRedis.del(objectReadsKey(name + period));
      }
    }
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  it('adds up what was read, for the day and for the month', async () => {
    reportObjectRead(100);
    reportObjectRead(20);
    await vi.advanceTimersByTimeAsync(1_000);
    await syncObjectReads(file);
    expect(saved()).toMatchObject({
      updatedAt: '2027-01-31T10:00:01.000Z',
      day: '2027-01-31',
      dayBytes: 120,
      month: '2027-01',
      monthBytes: 120,
      monthWarnBytes: 100 * GB,
      monthLimitBytes: 170 * GB,
      failures: 0,
      stopped: 0,
      turnedAway: 0,
    });

    vi.setSystemTime(new Date('2027-02-01T00:00:01Z'));
    reportObjectRead(7);
    await flushObjectReads();
    await syncObjectReads(file);
    expect(saved()).toMatchObject({
      day: '2027-02-01',
      dayBytes: 7,
      month: '2027-02',
      monthBytes: 7,
    });
  });

  it('counts the requests too', async () => {
    reportObjectRequest();
    reportObjectRequest();
    await flushObjectReads();
    await syncObjectReads(file);
    expect(saved()).toMatchObject({ dayRequests: 2, dayBytes: 0 });
  });

  it('starts the day and the month anew, and only when they change', async () => {
    reportObjectRead(100);
    await flushObjectReads();
    await syncObjectReads(file);
    vi.setSystemTime(new Date('2027-01-31T23:59:59Z'));
    await syncObjectReads(file);
    expect(saved()).toMatchObject({ dayBytes: 100, monthBytes: 100 });
    vi.setSystemTime(new Date('2027-02-01T00:00:00Z'));
    await syncObjectReads(file);
    expect(saved()).toMatchObject({
      day: '2027-02-01',
      dayBytes: 0,
      month: '2027-02',
      monthBytes: 0,
    });
    vi.setSystemTime(new Date('2027-02-02T00:00:00Z'));
    reportObjectRead(5);
    await flushObjectReads();
    await syncObjectReads(file);
    vi.setSystemTime(new Date('2027-02-03T00:00:00Z'));
    await syncObjectReads(file);
    expect(saved()).toMatchObject({ dayBytes: 0, monthBytes: 5 });
  });

  it('keeps the bytes of the day they were read in', async () => {
    vi.setSystemTime(new Date('2027-01-31T23:59:59.900Z'));
    reportObjectRead(100);
    vi.setSystemTime(new Date('2027-02-01T00:00:00.100Z'));
    await flushObjectReads();
    await syncObjectReads(file);
    expect(saved()).toMatchObject({ dayBytes: 0, monthBytes: 0 });
    await expect(ioRedis.get(objectReadsKey('2027-01-31'))).resolves.toBe(
      '100'
    );
  });

  it.each([
    ['fails', () => Promise.reject(new Error('READONLY'))],
    ['stays silent', () => new Promise(() => undefined)],
  ])('keeps the bytes for later when Redis %s', async (_name, answer) => {
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const incrby = vi
      .spyOn(ioRedis, 'incrby')
      .mockImplementation(answer as any);
    reportObjectRead(100);
    await vi.advanceTimersByTimeAsync(1_000 + redisDeadline.ms);
    expect(error).toHaveBeenCalled();
    incrby.mockRestore();
    // and comes back to them by itself
    await vi.advanceTimersByTimeAsync(1_000);
    await syncObjectReads(file);
    expect(saved()).toMatchObject({ dayBytes: 100, monthBytes: 100 });
  });

  it('does not hold the start of the app when Redis is silent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(ioRedis, 'get').mockImplementation(
      () => new Promise(() => undefined) as any
    );
    const synced = syncObjectReads(file);
    await vi.waitFor(() => expect(ioRedis.get).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(redisDeadline.ms);
    await expect(synced).resolves.toBeUndefined();
  });

  it('never leaves a counter without an end', async () => {
    const name = `endless-${Math.random()}`;
    await ioRedis.set(servedKey('address', name), 5);
    await countServed('address', name, 1);
    await expect(ioRedis.ttl(servedKey('address', name))).resolves.toBe(86_400);
  });

  it('goes on counting after Redis was emptied', async () => {
    reportObjectRead(100);
    await flushObjectReads();
    await syncObjectReads(file);
    await ioRedis.del(objectReadsKey('2027-01'));
    await ioRedis.del(objectReadsKey('2027-01-31'));
    reportObjectRead(5);
    await flushObjectReads();
    await syncObjectReads(file);
    expect(saved().monthBytes).toBeGreaterThanOrEqual(100);
    reportObjectRead(5);
    await flushObjectReads();
    await syncObjectReads(file);
    expect(saved().monthBytes).toBeGreaterThanOrEqual(105);
  });

  it('starts anew when the file is broken', async () => {
    await syncObjectReads(file);
    writeFileSync(file, '{"month":');
    reportObjectRead(5);
    await flushObjectReads();
    await syncObjectReads(file);
    expect(saved()).toMatchObject({ monthBytes: 5 });
  });

  it('only says so when the file cannot be written', async () => {
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    writeFileSync(join(directory, 'object-storage'), 'not a directory');
    await expect(syncObjectReads(file)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledOnce();
  });

  it('takes the monthly limit from the settings', async () => {
    vi.stubEnv('OBJECT_STORAGE_MONTHLY_READ_GB', '50');
    await syncObjectReads(file);
    expect(saved().monthLimitBytes).toBe(50 * GB);
    vi.stubEnv('OBJECT_STORAGE_MONTHLY_WARN_GB', '7');
    await syncObjectReads(file);
    expect(saved().monthWarnBytes).toBe(7 * GB);
    vi.stubEnv('OBJECT_STORAGE_MONTHLY_READ_GB', 'many');
    await syncObjectReads(file);
    expect(saved().monthLimitBytes).toBe(170 * GB);
  });

  it('counts the refusals of the storage', async () => {
    reportObjectFailure(503);
    reportObjectFailure();
    await flushObjectReads();
    await syncObjectReads(file);
    expect(saved()).toMatchObject({ failures: 2, refused: 0 });

    // the key was revoked, or the account is not paid
    reportObjectFailure(403);
    reportObjectFailure(401);
    await flushObjectReads();
    await syncObjectReads(file);
    expect(saved()).toMatchObject({ failures: 4, refused: 2 });
  });

  it.each([
    ['address', 10],
    ['file', 20],
  ] as const)(
    'stops one %s for a day after %i GB and nobody else',
    async (kind, limit) => {
      const name = `${kind}-${Math.random()}`;
      await expect(countServed(kind, name, limit * GB)).resolves.toBe(false);
      await expect(secondsUntilServed(kind, name)).resolves.toBe(0);

      vi.setSystemTime(new Date('2027-01-31T20:00:00Z'));
      await expect(countServed(kind, name, 1)).resolves.toBe(true);
      await expect(secondsUntilServed(kind, name)).resolves.toBe(86_400);
      await expect(secondsUntilServed(kind, 'other')).resolves.toBe(0);
      await syncObjectReads(file);
      expect(saved().stopped).toBe(1);

      // what was still on its way does not make it longer
      vi.setSystemTime(new Date('2027-01-31T21:00:00Z'));
      await expect(countServed(kind, name, 1)).resolves.toBe(true);
      await expect(secondsUntilServed(kind, name)).resolves.toBe(82_800);

      vi.setSystemTime(new Date('2027-02-01T20:00:01Z'));
      await expect(secondsUntilServed(kind, name)).resolves.toBe(0);
    }
  );

  it('takes the limits of an address and a file from the settings', async () => {
    vi.stubEnv('OBJECT_STORAGE_ADDRESS_DAILY_GB', '1');
    vi.stubEnv('OBJECT_STORAGE_FILE_DAILY_GB', '2');
    await expect(countServed('address', 'a', GB + 1)).resolves.toBe(true);
    await expect(countServed('file', 'f', GB + 1)).resolves.toBe(false);
  });
});
