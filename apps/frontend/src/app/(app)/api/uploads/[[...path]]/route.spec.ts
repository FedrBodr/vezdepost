import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

describe('uploads route', () => {
  let uploads: string;
  const get = (...path: string[]) =>
    GET(new NextRequest('http://localhost/uploads'), {
      params: Promise.resolve({ path }),
    });

  beforeEach(() => {
    uploads = mkdtempSync(join(tmpdir(), 'postiz-route-'));
    mkdirSync(join(uploads, 'folder'));
    writeFileSync(join(uploads, 'a.png'), 'picture');
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(uploads, { recursive: true, force: true });
  });

  it('sends a file', async () => {
    const response = await get('a.png');
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe('picture');
  });

  it.each([['gone.png'], ['folder'], ['a.png', 'more'], ['gone', 'a.png']])(
    'answers 404 when there is no file (%s)',
    async (...path) => {
      expect((await get(...path)).status).toBe(404);
    }
  );
});
