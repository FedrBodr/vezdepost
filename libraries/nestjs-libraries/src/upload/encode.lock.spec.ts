import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import {
  acquireEncodeLock,
  releaseEncodeLock,
  renewEncodeLock,
  withEncodeLock,
} from './ffmpeg';

// Runs on the in-memory Redis, or on a real one when REDIS_URL points at it
const LOCK = 'mediaEncodeLock';
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The lease of the holder runs out and another worker takes the lock
const takeOver = async () => {
  await ioRedis.pexpire(LOCK, 1);
  await wait(20);
  const token = await acquireEncodeLock('b');
  expect(token).toBeTruthy();
  return token!;
};

beforeEach(() => ioRedis.del(LOCK));
afterEach(async () => {
  vi.restoreAllMocks();
  await ioRedis.del(LOCK);
});

describe('encode lock', () => {
  it('is held by one worker and free again after a release', async () => {
    const token = (await acquireEncodeLock('a'))!;
    expect(await acquireEncodeLock('b')).toBeNull();
    expect(await renewEncodeLock(token)).toBe(true);
    await releaseEncodeLock(token);
    expect(await acquireEncodeLock('b')).toBeTruthy();
  });

  it('survives a former holder that falls asleep in the middle of a release', async () => {
    const old = (await acquireEncodeLock('a'))!;
    let current: string | undefined;
    // the sleep comes after every command that the release sends
    for (const command of ['get', 'eval'] as const) {
      const original = (ioRedis as any)[command].bind(ioRedis);
      vi.spyOn(ioRedis as any, command).mockImplementation(
        async (...args: any[]) => {
          const answer = await original(...args);
          if (!current) {
            current = 'taking';
            current = await takeOver();
          }
          return answer;
        }
      );
    }
    await releaseEncodeLock(old);
    vi.restoreAllMocks();
    expect(current).toMatch(/^b:/);
    expect(await ioRedis.get(LOCK)).toBe(current);
    expect(await acquireEncodeLock('c')).toBeNull();
  });

  it('is not prolonged by a former holder', async () => {
    const old = (await acquireEncodeLock('a'))!;
    await takeOver();
    await ioRedis.pexpire(LOCK, 300);
    expect(await renewEncodeLock(old)).toBe(false);
    await wait(400);
    expect(await ioRedis.get(LOCK)).toBeFalsy();
  });

  it('stops the work of a holder that has lost it', async () => {
    const old = (await acquireEncodeLock('a'))!;
    let current = '';
    await withEncodeLock(old, async (signal) => {
      current = await takeOver();
      await vi.waitFor(() => expect(signal.aborted).toBe(true), 5_000);
    });
    expect(await ioRedis.get(LOCK)).toBe(current);
  }, 10_000);

  it('does not start the work, or clean up after others, once it is lost', async () => {
    const old = (await acquireEncodeLock('a'))!;
    await takeOver();
    const job = vi.fn();
    await expect(withEncodeLock(old, job)).rejects.toThrow('lost');
    expect(job).not.toHaveBeenCalled();
  });
});
