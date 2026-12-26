import { spawn } from 'child_process';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

// Only local MP4/MOV input: ffmpeg must not follow playlists or other
// protocols embedded in user-supplied media.
export const SAFE_INPUT = ['-protocol_whitelist', 'file', '-f', 'mov'];

export class ProcessTimeout extends Error {}

export const runProcess = (
  command: string,
  args: string[],
  timeoutMs = 5 * 60 * 1_000
): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-2_000);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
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

let serialQueue: Promise<unknown> = Promise.resolve();

/** Runs CPU-heavy jobs (video encodes) one at a time per process. */
export const runSerially = <T>(job: () => Promise<T>): Promise<T> => {
  const result = serialQueue.then(job, job);
  serialQueue = result.catch(() => undefined);
  return result;
};

export const withTempDir = async <T>(
  fn: (dir: string) => Promise<T>
): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'postiz-media-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
