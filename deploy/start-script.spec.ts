import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const { scripts } = JSON.parse(
  readFileSync(join(process.cwd(), 'package.json'), 'utf8')
);

let bin: string;

/** Runs the real start script with pnpm and pm2 replaced by recorders. */
const start = (env: Record<string, string> = {}, failing = '') => {
  const log = join(bin, 'calls.log');
  writeFileSync(log, '');
  for (const name of ['pnpm', 'pm2']) {
    const file = join(bin, name);
    writeFileSync(
      file,
      `#!/bin/sh\necho "${name} $*" >> "${log}"\n[ "${name} $*" != "${failing}" ]\n`
    );
    chmodSync(file, 0o755);
  }
  let failed = false;
  try {
    execFileSync('/bin/sh', ['-c', scripts['pm2-run']], {
      env: { PATH: `${bin}:/usr/bin:/bin`, ...env },
      stdio: 'pipe',
    });
  } catch {
    failed = true;
  }
  return {
    failed,
    calls: readFileSync(log, 'utf8').trim().split('\n'),
  };
};

const usual = [
  'pm2 delete all',
  'pnpm run prisma-db-push',
  'pnpm run --parallel pm2',
  'pm2 logs',
];

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), 'start-script-'));
});
afterEach(() => {
  rmSync(bin, { recursive: true, force: true });
});

describe('start script of the image', () => {
  it('is what the image runs, and the update is prisma db push', () => {
    expect(
      readFileSync(join(process.cwd(), 'Dockerfile.vezdepost'), 'utf8')
    ).toContain('CMD ["sh", "-c", "nginx && pnpm run pm2"]');
    expect(scripts.pm2).toBe('pnpm run pm2-run');
    expect(scripts['prisma-db-push']).toContain(' db push --schema ');
  });

  it('updates the database before the app when the setting is absent', () => {
    expect(start()).toEqual({ failed: false, calls: usual });
  });

  it.each(['', 'false', '0', '1', 'TRUE', '"true"'])(
    'updates the database when SKIP_PRISMA_DB_PUSH is %s',
    (value) => {
      expect(start({ SKIP_PRISMA_DB_PUSH: value }).calls).toEqual(usual);
    }
  );

  it('leaves the database alone when SKIP_PRISMA_DB_PUSH is "true"', () => {
    expect(start({ SKIP_PRISMA_DB_PUSH: 'true' })).toEqual({
      failed: false,
      calls: usual.filter((call) => call !== 'pnpm run prisma-db-push'),
    });
  });

  it('does not start the app when the database update fails', () => {
    expect(start({}, 'pnpm run prisma-db-push')).toEqual({
      failed: true,
      calls: ['pm2 delete all', 'pnpm run prisma-db-push'],
    });
  });

  it('still starts when pm2 has nothing to delete', () => {
    expect(start({}, 'pm2 delete all')).toEqual({
      failed: false,
      calls: usual,
    });
    expect(
      start({ SKIP_PRISMA_DB_PUSH: 'true' }, 'pm2 delete all').calls
    ).toContain('pnpm run --parallel pm2');
  });
});
