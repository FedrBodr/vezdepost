import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import {
  reportObjectFailure,
  reportObjectRead,
} from '@gitroom/helpers/utils/object.storage';
import {
  countServedBytes,
  flushObjectReads,
  objectReadsKey,
  secondsUntilServed,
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
      for (const name of ['', 'failures:', 'refused:', 'stopped:']) {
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
    await vi.advanceTimersByTimeAsync(10_000);
    await syncObjectReads(file);
    expect(saved()).toMatchObject({
      updatedAt: '2027-01-31T10:00:10.000Z',
      day: '2027-01-31',
      dayBytes: 120,
      month: '2027-01',
      monthBytes: 120,
      monthLimitBytes: 170 * GB,
      failures: 0,
      stopped: 0,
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
    vi.stubEnv('OBJECT_STORAGE_MONTHLY_READ_GB', 'many');
    await syncObjectReads(file);
    expect(saved().monthLimitBytes).toBe(170 * GB);
  });

  it('counts the refusals of the storage', async () => {
    reportObjectFailure(503);
    reportObjectFailure();
    await vi.advanceTimersByTimeAsync(0);
    await syncObjectReads(file);
    expect(saved()).toMatchObject({ failures: 2, refused: 0 });

    // the key was revoked, or the account is not paid
    reportObjectFailure(403);
    reportObjectFailure(401);
    await vi.advanceTimersByTimeAsync(0);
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
      await expect(countServedBytes(kind, name, limit * GB)).resolves.toBe(
        false
      );
      await expect(secondsUntilServed(kind, name)).resolves.toBe(0);

      vi.setSystemTime(new Date('2027-01-31T20:00:00Z'));
      await expect(countServedBytes(kind, name, 1)).resolves.toBe(true);
      await expect(secondsUntilServed(kind, name)).resolves.toBe(86_400);
      await expect(secondsUntilServed(kind, 'other')).resolves.toBe(0);
      await syncObjectReads(file);
      expect(saved().stopped).toBe(1);

      // what was still on its way does not make it longer
      vi.setSystemTime(new Date('2027-01-31T21:00:00Z'));
      await expect(countServedBytes(kind, name, 1)).resolves.toBe(true);
      await expect(secondsUntilServed(kind, name)).resolves.toBe(82_800);

      vi.setSystemTime(new Date('2027-02-01T20:00:01Z'));
      await expect(secondsUntilServed(kind, name)).resolves.toBe(0);
    }
  );

  it('takes the limits of an address and a file from the settings', async () => {
    vi.stubEnv('OBJECT_STORAGE_ADDRESS_DAILY_GB', '1');
    vi.stubEnv('OBJECT_STORAGE_FILE_DAILY_GB', '2');
    await expect(countServedBytes('address', 'a', GB + 1)).resolves.toBe(true);
    await expect(countServedBytes('file', 'f', GB + 1)).resolves.toBe(false);
  });
});
