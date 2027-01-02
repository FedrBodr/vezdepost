import { spawn } from 'child_process';
import { mkdir, mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';

// Only local MP4/MOV input: ffmpeg must not follow playlists or other
// protocols embedded in user-supplied media.
export const SAFE_INPUT = ['-protocol_whitelist', 'file', '-f', 'mov'];

export class ProcessTimeout extends Error {}

export const runProcess = (
  command: string,
  args: string[],
  timeoutMs = 5 * 60 * 1_000,
  signal?: AbortSignal
): Promise<string> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new Error(`${command} was stopped`));
    }
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    const stop = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', stop);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-2_000);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (code === 0) {
        resolve(stdout);
      } else if (timedOut) {
        reject(
          new ProcessTimeout(`${command} timed out after ${timeoutMs} ms`)
        );
      } else {
        reject(new Error(`${command} exited with ${code}: ${stderr}`));
      }
    });
  });

export const withTempDir = async <T>(
  fn: (dir: string) => Promise<T>,
  root = tmpdir()
): Promise<T> => {
  const dir = await mkdtemp(join(root, 'postiz-media-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

// One video encode at a time across every process that shares the Redis. The
// lock lives only while its holder keeps renewing it, so a crash or a restart
// frees it by itself.
const ENCODE_LOCK = 'mediaEncodeLock';
const ENCODE_LOCK_TTL_MS = 30_000;
const ENCODE_LOCK_RENEW_MS = 2_000;
const encodeRoot = () => join(tmpdir(), 'postiz-encode');

/** Resolves to the token of the lock, or null when somebody else holds it. */
export const acquireEncodeLock = async (owner: string) => {
  const token = `${owner}:${makeId(10)}`;
  return (await ioRedis.set(
    ENCODE_LOCK,
    token,
    'PX',
    ENCODE_LOCK_TTL_MS,
    'NX'
  ))
    ? token
    : null;
};

export const isEncoding = async (owner: string) =>
  !!(await ioRedis.get(ENCODE_LOCK))?.startsWith(`${owner}:`);

// Comparing and acting is one step inside Redis: a holder that slept through
// its lease must not touch the lock of whoever has it now
export const RENEW_OWN =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) end return 0";
export const DELETE_OWN =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0";

/** False when the lock is lost: the holder has to stop. */
export const renewEncodeLock = async (token: string) =>
  (await ioRedis.eval(
    RENEW_OWN,
    1,
    ENCODE_LOCK,
    token,
    ENCODE_LOCK_TTL_MS
  )) === 1;

export const releaseEncodeLock = async (token: string) => {
  await ioRedis.eval(DELETE_OWN, 1, ENCODE_LOCK, token);
};

/**
 * An ffmpeg outlives a crashed Node process. Only the holder of the lock may
 * encode, so whatever still runs when it changes hands is such a leftover. Only
 * for the holder: called by anybody else, it kills a live encode.
 */
export const removeAbandonedEncodes = async (token: string) => {
  if (!(await renewEncodeLock(token))) {
    throw new Error('The encode lock is lost');
  }
  await runProcess('pkill', ['-KILL', '-f', `${encodeRoot()}/`]).catch(
    () => undefined
  );
  await rm(encodeRoot(), { recursive: true, force: true });
  await mkdir(encodeRoot());
};

/**
 * Runs an encode under an acquired lock and releases it. The signal fires when
 * the lock is lost or the result is no longer wanted; the job has to write its
 * files into the given directory for a leftover to be recognized.
 */
export const withEncodeLock = async <T>(
  token: string,
  job: (signal: AbortSignal, dir: string) => Promise<T>,
  isWanted: () => Promise<boolean> = async () => true
): Promise<T> => {
  const controller = new AbortController();
  let renewedAt = Date.now();
  const renew = async () => {
    const startedAt = Date.now();
    if ((await renewEncodeLock(token)) && (await isWanted())) {
      renewedAt = startedAt;
    } else {
      controller.abort();
    }
  };
  const timer = setInterval(() => {
    // Redis is out of reach for so long that somebody else may have the lock
    if (Date.now() - renewedAt > ENCODE_LOCK_TTL_MS) {
      controller.abort();
    }
    renew().catch(() => undefined);
  }, ENCODE_LOCK_RENEW_MS);
  try {
    await removeAbandonedEncodes(token);
    return await withTempDir(
      (dir) => job(controller.signal, dir),
      encodeRoot()
    );
  } finally {
    clearInterval(timer);
    // an unreleased lock expires by itself
    await releaseEncodeLock(token).catch(() => undefined);
  }
};

/** Waits for the lock and runs the encode. */
export const runSerially = async <T>(
  job: (signal: AbortSignal, dir: string) => Promise<T>
): Promise<T> => {
  let token = await acquireEncodeLock('serial');
  while (!token) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    token = await acquireEncodeLock('serial');
  }
  return withEncodeLock(token, job);
};
