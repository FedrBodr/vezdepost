import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  CreateBucketCommand,
  ListObjectsV2Command,
  PutBucketVersioningCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { describeObject } from '@gitroom/helpers/utils/object.storage';
import { LocalStorage } from './local.storage';
import { ObjectStorageTransfer, QueuedPost } from './object.storage.transfer';

// How to start the storage: object.storage.minio.spec.ts in the helpers.
// OBJECT_STORAGE_TEST_FILES=77000 also copies that many small files and three
// of 1 GiB: takes 4 GB of the disk here, and as much in the storage.
const endpoint = process.env.OBJECT_STORAGE_TEST_ENDPOINT;
const MANY = Number(process.env.OBJECT_STORAGE_TEST_FILES || 0);
const HOUR = 60 * 60 * 1000;

describe.skipIf(!endpoint)('the transfer to a real S3', () => {
  let bucket: string;
  let root: string;
  let uploads: string;
  let client: S3Client;
  let count = 0;

  const newKey = (day: string) =>
    `${day}/${(++count).toString(16).padStart(32, '0')}.jpg`;
  const write = (key: string, body: Buffer, age = HOUR) => {
    const path = join(uploads, key);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    const at = new Date(Date.now() - age);
    utimesSync(path, at, at);
    return path;
  };
  const today = () => {
    const now = new Date();
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
      .map((part) => String(part).padStart(2, '0'))
      .join('/');
  };
  let queue: QueuedPost[];
  const transfer = () =>
    new ObjectStorageTransfer({
      directory: join(root, 'config'),
      bytesPerSecond: 1e12,
      queue: async () => queue,
      // the time of an object is the time of the storage
      syncMarginMs: 0,
      // as many passes as a slow connection would need
      sliceMs: 20_000,
    });
  const wait = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const setMode = async (mode: string) => {
    if (mode === 'move') {
      // both times are in whole seconds
      await wait(2_100);
      writeFileSync(
        join(root, 'config/copy-synced.json'),
        JSON.stringify({
          startedAt: new Date().toISOString().replace(/\.\d+Z/, 'Z'),
          files: 1,
          bytes: 1,
        })
      );
    }
    writeFileSync(join(root, 'config/mode'), mode);
  };
  const onDisk = (key: string) => existsSync(join(uploads, key));
  const post = (key: string): QueuedPost => ({
    id: key,
    publishAt: Date.now() + HOUR,
    sources: [`https://app.example.test/uploads/${key}`],
  });
  const md5Of = async (key: string) => {
    const md5 = createHash('md5');
    for await (const chunk of createReadStream(join(uploads, key))) {
      md5.update(chunk);
    }
    return md5.digest('hex');
  };
  const status = () =>
    JSON.parse(readFileSync(join(root, 'config/status.json'), 'utf8'));

  beforeAll(() => {
    client = new S3Client({
      endpoint,
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId: 'minio-user',
        secretAccessKey: 'minio-password',
      },
    });
  });
  beforeEach(async () => {
    queue = [];
    bucket = `transfer-${Date.now()}`;
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
    // as the real one; without the versions MinIO obeys If-None-Match strictly
    await client.send(
      new PutBucketVersioningCommand({
        Bucket: bucket,
        VersioningConfiguration: { Status: 'Enabled' },
      })
    );
    root = mkdtempSync(join(tmpdir(), 'postiz-minio-transfer-'));
    uploads = join(root, 'uploads');
    mkdirSync(uploads);
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'config/mode'), 'copy');
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('OBJECT_STORAGE_ENDPOINT', endpoint!);
    vi.stubEnv('OBJECT_STORAGE_REGION', 'us-east-1');
    vi.stubEnv('OBJECT_STORAGE_BUCKET', bucket);
    vi.stubEnv('OBJECT_STORAGE_ACCESS_KEY', 'minio-user');
    vi.stubEnv('OBJECT_STORAGE_SECRET_KEY', 'minio-password');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }, 120_000);
  afterAll(() => client.destroy());

  // If-None-Match alone does not hold here: without the mark of removeFile
  // some of these files open again
  it('never brings back a file that is removed while it is sent', async () => {
    const mover = transfer();
    const remover = new LocalStorage(uploads);
    const keys: string[] = [];
    for (let i = 0; i < 100; i++) {
      const key = newKey(today());
      keys.push(key);
      write(key, randomBytes(2_000));
      let removed: Promise<unknown> | undefined;
      // called right before the body goes
      (mover as any)._pace = async () => {
        removed ||= remover.removeFile(join(uploads, key));
        await new Promise((resolve) => setTimeout(resolve, i % 5));
      };
      await mover.run();
      await removed;
    }
    await mover.run();
    const back: string[] = [];
    for (const key of keys) {
      const object = await describeObject(key);
      if (object?.size !== 0 || existsSync(join(uploads, key))) back.push(key);
    }
    expect(back).toEqual([]);
  }, 60_000);

  it('never leaves on the disk a file that is removed while it comes back', async () => {
    const remover = new LocalStorage(uploads);
    const keys = Array.from({ length: 60 }, () => newKey('2026/07/01'));
    for (const key of keys) write(key, randomBytes(2_000), 60 * 24 * HOUR);
    await transfer().run();
    await setMode('move');
    await transfer().run();
    expect(keys.filter(onDisk)).toEqual([]);

    const removed = keys.filter((_key, i) => i % 3);
    const kept = keys.filter((_key, i) => !(i % 3));
    for (const [i, key] of removed.entries()) {
      queue = [post(key)];
      const passing = transfer().run();
      // the whole way back takes some ten milliseconds
      await wait(i % 20);
      await remover.removeFile(join(uploads, key));
      await passing;
      expect(onDisk(key)).toBe(false);
    }
    queue = kept.map(post);
    await transfer().run();
    expect(keys.filter(onDisk)).toEqual(kept);
    expect(status()).toMatchObject({ mismatched: 0, queueMissing: {} });
  }, 120_000);

  it.skipIf(!MANY)(
    'copies all the files, frees the disk and brings everything back',
    async () => {
      const sums = new Map<string, string>();
      for (let i = 0; i < MANY; i++) {
        const day = new Date(Date.UTC(2026, 6, 1 + (i % 180)))
          .toISOString()
          .slice(0, 10)
          .replaceAll('-', '/');
        const key = newKey(day);
        const body = randomBytes(500 + (i % 3_000));
        write(key, body, 60 * 24 * HOUR);
        sums.set(key, createHash('md5').update(body).digest('hex'));
      }
      const block = randomBytes(64 * 1024 * 1024);
      for (let i = 0; i < 3; i++) {
        const key = newKey('2026/07/01');
        const path = write(key, Buffer.from(''));
        const handle = openSync(path, 'w');
        for (let part = 0; part < 16; part++) {
          block[0] = i * 16 + part;
          writeSync(handle, block);
        }
        closeSync(handle);
        const at = new Date(Date.now() - 60 * 24 * HOUR);
        utimesSync(path, at, at);
        sums.set(key, await md5Of(key));
      }

      const startedAt = Date.now();
      let passes = 1;
      // every pass is a new process: nothing is kept in the memory
      while ((await transfer().run()).more) passes++;
      const seconds = Math.round((Date.now() - startedAt) / 1000);

      const stored = new Map<string, string>();
      let ContinuationToken: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({ Bucket: bucket, ContinuationToken })
        );
        for (const { Key, ETag } of page.Contents || []) {
          stored.set(Key!, ETag!.replaceAll('"', ''));
        }
        ContinuationToken = page.NextContinuationToken;
      } while (ContinuationToken);
      console.log(
        `waiting ${status().waiting}, unchecked ${status().unchecked}`
      );
      console.log(
        `${stored.size} objects, ${passes} passes, ${seconds} s, ${Math.round(
          process.memoryUsage().rss / 1024 ** 2
        )} MB of memory`
      );
      expect(stored.size).toBe(MANY + 3);
      const wrong = [...sums].filter(([key, md5]) => stored.get(key) !== md5);
      expect(wrong).toEqual([]);
      expect(status()).toMatchObject({
        waiting: 0,
        unchecked: 0,
        mismatched: 0,
        bucket: { files: MANY + 3 },
      });

      const timed = async (name: string, job: () => Promise<unknown>) => {
        const startedAt = Date.now();
        const result = await job();
        console.log(
          `${name}: ${Math.round((Date.now() - startedAt) / 1000)} s`,
          result ?? ''
        );
      };
      const keys = [...sums.keys()];
      const queued = keys.filter((_key, i) => i % 1_000 === 0);
      queue = queued.map(post);
      await setMode('move');
      await timed('erased', async () => {
        while ((await transfer().run()).more);
      });
      expect(keys.filter(onDisk)).toEqual(queued);
      expect(status()).toMatchObject({ mismatched: 0, alerts: {} });

      await setMode('off');
      await timed('returned', () => transfer().returnAll(true));
      const spoiled: string[] = [];
      for (const key of keys) {
        if (!onDisk(key) || (await md5Of(key)) !== sums.get(key)) {
          spoiled.push(key);
        }
      }
      expect(spoiled).toEqual([]);
    },
    60 * 60_000
  );
});
