import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startObjectStorage } from '@gitroom/helpers/utils/object.storage.test.server';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { LocalStorage, removedObjectKey } from './local.storage';

const KEY = `2027/01/02/${'0f'.repeat(16)}.jpg`;
const URL_OF_KEY = `https://app.example.test/uploads/${KEY}`;

describe('LocalStorage.removeFile in two places', () => {
  let uploads: string;
  let storage: Awaited<ReturnType<typeof startObjectStorage>>;
  let remover: LocalStorage;
  const logged: unknown[][] = [];
  const file = (key = KEY) => join(uploads, key);
  const onDisk = (key = KEY) => {
    mkdirSync(dirname(file(key)), { recursive: true });
    writeFileSync(file(key), 'picture');
  };

  beforeEach(async () => {
    uploads = mkdtempSync(join(tmpdir(), 'postiz-remove-two-'));
    storage = await startObjectStorage();
    storage.configure();
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
    remover = new LocalStorage(uploads);
    await ioRedis.del(removedObjectKey(KEY));
    logged.length = 0;
    for (const level of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => {
        logged.push(args);
      });
    }
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await storage.stop();
    rmSync(uploads, { recursive: true, force: true });
  });

  it.each([
    ['in both places', true, true],
    ['on the disk only', true, false],
    ['in the storage only', false, true],
    ['in neither place', false, false],
  ])('removes a file that is %s', async (_name, disk, stored) => {
    if (disk) onDisk();
    if (stored) storage.put(KEY, 'picture');
    await expect(remover.removeFile(URL_OF_KEY)).resolves.toBe(true);
    expect(existsSync(file())).toBe(false);
    // also when there was no object: a late copy must not open the file again
    expect(storage.objects.get(KEY)!.body).toHaveLength(0);
    expect(logged).toEqual([]);
  });

  it('can be repeated, also by the path on the disk', async () => {
    onDisk();
    await remover.removeFile(file());
    await expect(remover.removeFile(file())).resolves.toBe(true);
    expect(storage.objects.get(KEY)!.body).toHaveLength(0);
  });

  it('marks the file as deleted for a day before it is emptied', async () => {
    const steps: string[] = [];
    storage.state.intercept = () => {
      steps.push('emptied');
      return false;
    };
    const set = vi.spyOn(ioRedis, 'set').mockImplementation((async () => {
      steps.push('marked');
      return 'OK';
    }) as any);
    await remover.removeFile(URL_OF_KEY);
    expect(set).toHaveBeenCalledWith(
      removedObjectKey(KEY),
      expect.any(Number),
      'EX',
      24 * 60 * 60
    );
    expect(steps).toEqual(['marked', 'emptied']);
  });

  it('removes a file that came back to the disk meanwhile', async () => {
    onDisk();
    storage.state.intercept = () => {
      onDisk();
      return false;
    };
    await expect(remover.removeFile(URL_OF_KEY)).resolves.toBe(true);
    expect(existsSync(file())).toBe(false);
  });

  it('fails when the storage does not take it, and works when repeated', async () => {
    onDisk();
    storage.put(KEY, 'picture');
    storage.fail(403);
    const error = await remover.removeFile(URL_OF_KEY).catch((err) => err);
    expect(error).toMatchObject({ code: 'OBJECT_STORAGE_UNAVAILABLE' });
    expect(`${error.stack}${JSON.stringify([error, logged])}`).not.toMatch(
      /X-Amz|test-access|test-secret/
    );

    storage.state.intercept = undefined;
    await expect(remover.removeFile(URL_OF_KEY)).resolves.toBe(true);
    expect(storage.objects.get(KEY)!.body).toHaveLength(0);
  });

  it('leaves a MOV to the disk', async () => {
    const mov = KEY.replace('.jpg', '.mov');
    onDisk(mov);
    await expect(remover.removeFile(file(mov))).resolves.toBe(true);
    expect(existsSync(file(mov))).toBe(false);
    expect(storage.requests).toEqual([]);
  });

  it.each([
    ['another site', () => `https://cdn.example.test/uploads/${KEY}`],
    ['dots in the path', () => `../${KEY}`],
    ['a directory that is not there', () => URL_OF_KEY],
  ])('refuses %s in both places', async (name, path) => {
    if (name === 'a directory that is not there') {
      vi.stubEnv('UPLOAD_DIRECTORY', join(uploads, 'unmounted'));
    }
    storage.put(KEY, 'picture');
    await expect(remover.removeFile(path())).resolves.toBe(false);
    expect(storage.requests).toEqual([]);
  });

  it('removes from the disk only without the variables', async () => {
    vi.stubEnv('OBJECT_STORAGE_ENDPOINT', '');
    vi.stubEnv('OBJECT_STORAGE_REGION', '');
    vi.stubEnv('OBJECT_STORAGE_BUCKET', '');
    vi.stubEnv('OBJECT_STORAGE_ACCESS_KEY', '');
    vi.stubEnv('OBJECT_STORAGE_SECRET_KEY', '');
    const set = vi.spyOn(ioRedis, 'set');
    onDisk();
    await expect(remover.removeFile(URL_OF_KEY)).resolves.toBe(true);
    expect(existsSync(file())).toBe(false);
    expect(storage.requests).toEqual([]);
    expect(set).not.toHaveBeenCalled();
  });

  it('keeps a broken upload away from the storage', async () => {
    const broken = new Readable({
      read() {
        this.push('pic');
        this.destroy(new Error('closed'));
      },
    });
    await expect(
      remover.uploadStream(broken, 'image/jpeg', 'jpg')
    ).rejects.toThrow('closed');
    const files = readdirSync(uploads, { recursive: true }) as string[];
    expect(files.filter((name) => name.endsWith('.jpg'))).toEqual([]);
    expect(storage.requests).toEqual([]);
  });
});
