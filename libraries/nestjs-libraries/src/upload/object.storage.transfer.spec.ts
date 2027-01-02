import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { storeNewObject } from '@gitroom/helpers/utils/object.storage';
import { startObjectStorage } from '@gitroom/helpers/utils/object.storage.test.server';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { LocalStorage, removedObjectKey } from './local.storage';
import {
  ObjectStorageTransfer,
  parseTransferMode,
} from './object.storage.transfer';

// Runs on the in-memory Redis, or on a real one when REDIS_URL points at it
const LOCK = 'objectStorageTransferLock';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;

let nextName = 0;
const newName = (ext = 'jpg') =>
  `${(++nextName).toString(16).padStart(32, '0')}.${ext}`;
const folderOf = (at: number) => {
  const date = new Date(at);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('/');
};
const TODAY = folderOf(Date.now());
const OLD = folderOf(Date.now() - 60 * DAY);

describe('ObjectStorageTransfer', () => {
  let root: string;
  let uploads: string;
  let config: string;
  let storage: Awaited<ReturnType<typeof startObjectStorage>>;

  const file = (key: string) => join(uploads, key);
  const onDisk = (key: string, body = `body of ${key}`, age = HOUR) => {
    mkdirSync(dirname(file(key)), { recursive: true });
    writeFileSync(file(key), body);
    const at = new Date(Date.now() - age);
    utimesSync(file(key), at, at);
    return key;
  };
  const mode = (text: string) => {
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, 'mode'), text);
  };
  const transfer = (options = {}) =>
    new ObjectStorageTransfer({
      directory: config,
      bytesPerSecond: 1e9,
      ...options,
    });
  const status = () =>
    JSON.parse(readFileSync(join(config, 'status.json'), 'utf8'));
  const stored = (key: string) => storage.objects.get(key)?.body.toString();
  const puts = () => storage.requests.filter(({ method }) => method === 'PUT');
  const clearMarks = async () => {
    await ioRedis.del(LOCK);
    let cursor = '0';
    do {
      const [next, keys] = await ioRedis.scan(
        cursor,
        'MATCH',
        removedObjectKey('*')
      );
      for (const key of keys) await ioRedis.del(key);
      cursor = next;
    } while (cursor !== '0');
  };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'postiz-transfer-'));
    uploads = join(root, 'uploads');
    config = join(root, 'object-storage');
    mkdirSync(uploads);
    storage = await startObjectStorage();
    storage.configure();
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
    await clearMarks();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await clearMarks();
    await storage.stop();
    rmSync(root, { recursive: true, force: true });
  });

  describe('mode', () => {
    it.each([
      ['copy', { kind: 'copy' }],
      ['move\n', { kind: 'move' }],
      ['off\n', { kind: 'off' }],
      ['copy\n2026-08-14\n', { kind: 'copy', day: '2026/08/14' }],
      ['move\nolder-than=30', { kind: 'move', olderThanDays: 30 }],
    ])('reads %j', (text, expected) => {
      expect(parseTransferMode(text)).toEqual(expected);
    });

    it.each([
      '',
      'Move',
      'copy everything',
      'copy\n2026-8-14',
      'move\nolder-than=',
      'move\nolder-than=0',
      'move\nolder-than=3d',
      'move\n2026-08-14\nolder-than=30',
    ])('takes %j for off and says so', (text) => {
      expect(parseTransferMode(text)).toEqual({ kind: 'off', invalid: true });
    });

    it('does nothing at all without the file', async () => {
      onDisk(`${TODAY}/${newName()}`);
      const scan = vi.spyOn(ioRedis, 'scan');
      await expect(transfer().run()).resolves.toEqual({ more: false });
      expect(storage.requests).toEqual([]);
      expect(scan).not.toHaveBeenCalled();
      expect(existsSync(config)).toBe(false);
    });

    it('does nothing at all without the variables', async () => {
      vi.stubEnv('OBJECT_STORAGE_BUCKET', '');
      vi.stubEnv('OBJECT_STORAGE_ENDPOINT', '');
      vi.stubEnv('OBJECT_STORAGE_REGION', '');
      vi.stubEnv('OBJECT_STORAGE_ACCESS_KEY', '');
      vi.stubEnv('OBJECT_STORAGE_SECRET_KEY', '');
      mode('copy');
      onDisk(`${TODAY}/${newName()}`);
      await expect(transfer().run()).resolves.toEqual({ more: false });
      expect(storage.requests).toEqual([]);
      expect(existsSync(join(config, 'status.json'))).toBe(false);
    });

    it.each([
      ['off', undefined],
      ['cpoy', expect.any(String)],
    ])('copies nothing in the mode %j', async (text, alert) => {
      mode(text);
      onDisk(`${TODAY}/${newName()}`);
      await transfer().run();
      expect(puts()).toEqual([]);
      expect(status()).toMatchObject({ mode: 'off' });
      expect(status().alerts.mode).toEqual(alert);
    });

    it('is read before every file', async () => {
      mode('copy');
      for (let i = 0; i < 20; i++) onDisk(`${OLD}/${newName()}`);
      storage.state.afterStore = () => mode('off');
      await expect(transfer().run()).resolves.toEqual({ more: true });
      // the four that were on their way
      expect(storage.objects.size).toBeLessThanOrEqual(4);
      await transfer().run();
      expect(storage.objects.size).toBeLessThanOrEqual(4);
    });

    it('copies one day only', async () => {
      mode(`copy\n${OLD.replaceAll('/', '-')}`);
      const wanted = onDisk(`${OLD}/${newName()}`);
      onDisk(`${TODAY}/${newName()}`);
      onDisk(`2026/01/05/${newName()}`);
      await transfer().run();
      expect([...storage.objects.keys()]).toEqual([wanted]);
      expect(status()).toMatchObject({ waiting: 0, unchecked: 0 });
    });

    it('copies only what is older than the given days', async () => {
      mode('copy\nolder-than=30');
      const wanted = onDisk(`${OLD}/${newName()}`, 'old', 60 * DAY);
      onDisk(`${TODAY}/${newName()}`, 'new', 29 * DAY);
      await transfer().run();
      expect([...storage.objects.keys()]).toEqual([wanted]);
      expect(status()).toMatchObject({ waiting: 0, unchecked: 0 });
    });

    it.each(['copy', `move\n${OLD.replaceAll('/', '-')}`])(
      'copies everything in the mode %j',
      async (text) => {
        mode(text);
        const keys = [`${OLD}/${newName()}`, `${TODAY}/${newName()}`];
        keys.forEach((key) => onDisk(key));
        await transfer().run();
        expect([...storage.objects.keys()].sort()).toEqual(keys.sort());
      }
    );

    it('never removes anything from the disk while it copies', async () => {
      mode('copy');
      const key = onDisk(`${OLD}/${newName()}`, 'picture', 60 * DAY);
      for (let i = 0; i < 3; i++) await transfer().run();
      expect(readFileSync(file(key), 'utf8')).toBe('picture');
      expect(stored(key)).toBe('picture');
    });
  });

  describe('copying', () => {
    beforeEach(() => mode('copy'));

    it('sends the file once, with its sums and its time', async () => {
      const key = onDisk(`${OLD}/${newName()}`, 'picture');
      const at = Math.floor((Date.now() - HOUR) / 1000);
      utimesSync(file(key), at, at);
      await transfer().run();
      await transfer().run();
      expect(stored(key)).toBe('picture');
      expect(puts()).toHaveLength(1);
      expect(puts()[0].headers).toMatchObject({
        'if-none-match': '*',
        'content-length': '7',
        'content-md5': createHash('md5').update('picture').digest('base64'),
        'x-amz-meta-sha256': createHash('sha256')
          .update('picture')
          .digest('hex'),
        'x-amz-meta-mtime': String(at),
      });
      expect(status()).toMatchObject({
        mode: 'copy',
        waiting: 0,
        unchecked: 0,
        mismatched: 0,
        alerts: {},
      });
      expect(status().full.finishedAt).toBeTruthy();
      expect(status().bucket).toMatchObject({ files: 1, bytes: 7 });
    });

    it.each(['jpg', 'png', 'mp4', 'mp3', 'wav', 'oga', 'avif'])(
      'takes a %s',
      async (ext) => {
        const key = onDisk(`${TODAY}/${newName(ext)}`);
        await transfer().run();
        expect(storage.objects.has(key)).toBe(true);
      }
    );

    it('leaves alone what it does not know', async () => {
      const outside = join(root, 'secret.jpg');
      writeFileSync(outside, 'secret');
      onDisk(`${TODAY}/${newName()}`, 'being written', 0);
      onDisk(`${TODAY}/${newName('mov')}`);
      onDisk(`${TODAY}/report.jpg`);
      onDisk(`${TODAY}/${newName('html')}`);
      onDisk(`${TODAY}/${newName()}`, '');
      onDisk(`2000/01/01/${newName()}`);
      onDisk(`other/01/01/${newName()}`);
      symlinkSync(outside, file(`${TODAY}/${newName()}`));
      await transfer().run();
      expect(puts()).toEqual([]);
      // the name, the type, the empty one and the link; not the MOV
      expect(status()).toMatchObject({ waiting: 0, unknown: 4 });
    });

    it('takes a file of the last minutes on a later pass', async () => {
      const key = onDisk(`${TODAY}/${newName()}`, 'fresh', 9 * 60_000);
      const mover = transfer();
      await mover.run();
      expect(storage.objects.has(key)).toBe(false);
      onDisk(key, 'fresh', 11 * 60_000);
      await mover.run();
      expect(stored(key)).toBe('fresh');
    });

    it('does not ask about a day without news', async () => {
      onDisk(`${TODAY}/${newName()}`);
      const mover = transfer();
      await mover.run();
      const before = storage.requests.length;
      await mover.run();
      // a file that is too fresh to be sent is no news yet
      onDisk(`${TODAY}/${newName()}`, 'fresh', 60_000);
      await mover.run();
      expect(storage.requests.length).toBe(before);
      const key = onDisk(`${TODAY}/${newName()}`);
      await mover.run();
      expect(storage.objects.has(key)).toBe(true);
    });

    it('sees all the pages of a list', async () => {
      storage.state.pageSize = 2;
      for (let i = 0; i < 7; i++) onDisk(`${OLD}/${newName()}`);
      await transfer().run();
      await transfer().run();
      expect(puts()).toHaveLength(7);
      expect(status().bucket.files).toBe(7);
    });

    it('looks at all the days with one list of the bucket', async () => {
      const days = Array.from({ length: 12 }, (_, i) =>
        folderOf(Date.now() - (40 + i) * DAY)
      );
      const keys = days.map((day) => onDisk(`${day}/${newName()}`));
      // also what is not on the disk any more, before, between and after
      const others = [
        `2020/01/01/${newName()}`,
        `${days[5]}/${newName()}`,
        `large/${OLD}/${newName('mp4')}`,
      ];
      others.forEach((key) => storage.put(key, 'other'));
      storage.state.pageSize = 4;
      const lists = () =>
        storage.requests.filter(({ url }) => url.searchParams.has('list-type'));
      await transfer().run();
      expect(keys.every((key) => storage.objects.has(key))).toBe(true);
      expect(lists().length).toBeLessThanOrEqual(4);
      // with what was sent on the way
      const sent = keys.reduce((all, key) => all + stored(key)!.length, 0);
      expect(status().bucket).toMatchObject({
        files: 15,
        bytes: 15 + sent,
        largeBytes: 5,
      });

      // and the same in many passes, each goes on with the list
      mode('copy\n');
      storage.requests.length = 0;
      let passes = 0;
      do {
        passes++;
        rmSync(file(keys[0]), { force: true });
        keys[0] = onDisk(`${days[0]}/${newName()}`);
      } while ((await transfer({ sliceMs: 0 }).run()).more && passes < 50);
      expect(status().bucket.files).toBeGreaterThanOrEqual(15);
      expect(status().bucket.files).toBeLessThanOrEqual(15 + passes);
    });

    it('goes past a day whose files are refused', async () => {
      const bad = folderOf(Date.now() - 70 * DAY);
      const worse = folderOf(Date.now() - 69 * DAY);
      for (let i = 0; i < 30; i++) onDisk(`${bad}/${newName()}`);
      onDisk(`${worse}/${newName()}`);
      const good = onDisk(`${OLD}/${newName()}`);
      storage.state.intercept = (req, res) => {
        if (
          req.method !== 'PUT' ||
          ![bad, worse].some((day) => req.url!.includes(day))
        ) {
          return false;
        }
        res.writeHead(403).end();
        return true;
      };
      await transfer().run();
      expect(storage.objects.has(good)).toBe(true);
      // not one by one: eight refusals are enough to leave the day
      expect(puts().length).toBeLessThan(30);
      expect(status()).toMatchObject({ waiting: 31, unchecked: 0 });
      storage.state.intercept = undefined;
      await transfer().run();
      expect(status()).toMatchObject({ waiting: 0, unchecked: 0 });
    });

    it('comes to every day even when everything is refused', async () => {
      const days = Array.from({ length: 8 }, (_, i) =>
        folderOf(Date.now() - (40 + i) * DAY)
      );
      for (const day of [TODAY, ...days]) {
        for (let i = 0; i < 9; i++) onDisk(`${day}/${newName()}`);
      }
      storage.state.intercept = (req, res) =>
        req.method === 'PUT' && !!res.writeHead(403).end();
      const before = puts().length;
      await transfer().run();
      expect(puts().length - before).toBeLessThan(50);
      expect(status().failingSince).toBeTruthy();
      for (let i = 0; i < 9; i++) await transfer().run();
      expect(status()).toMatchObject({ unchecked: 0, waiting: 81 });
    });

    it('catches up at once when the storage takes files again', async () => {
      const days = Array.from({ length: 23 }, (_, i) =>
        folderOf(Date.now() - (40 + i) * DAY)
      );
      for (const day of days) {
        for (let i = 0; i < 2; i++) onDisk(`${day}/${newName()}`);
      }
      // refused two of three, so that no pass gives up
      let asked = 0;
      storage.state.intercept = (req, res) =>
        req.method === 'PUT' && ++asked % 3 !== 0 && !!res.writeHead(403).end();
      const mover = transfer();
      await mover.run();
      expect(status().waiting).toBeGreaterThan(20);
      // nothing is taken: the next try is in five minutes
      storage.state.intercept = (req, res) =>
        req.method === 'PUT' && !!res.writeHead(403).end();
      await expect(mover.run()).resolves.toEqual({ more: false });

      storage.state.intercept = undefined;
      let passes = 1;
      while ((await mover.run()).more && passes < 50) passes++;
      expect(passes).toBeLessThan(10);
      expect(status()).toMatchObject({ waiting: 0 });
      expect(storage.objects.size).toBe(46);
    });

    it('tells about the files that stay on the disk only, once a day', async () => {
      const unknown = () =>
        Object.entries(status().alerts).filter(([id]) =>
          id.startsWith('unknown:')
        ) as Array<[string, string]>;
      onDisk(`${OLD}/report.jpg`);
      onDisk(`${TODAY}/${newName('html')}`);
      const mover = transfer();
      await mover.run();
      const [[first, text]] = unknown();
      expect(text).toContain('2');
      expect(text).not.toMatch(/report|[\da-f]{32}/);
      await mover.run();
      expect(unknown()).toEqual([[first, text]]);

      // a new one within the day waits for its turn
      onDisk(`${TODAY}/second.html`);
      await mover.run();
      expect(unknown()).toEqual([[first, text]]);
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + DAY);
      await mover.run();
      const [[second, more]] = unknown();
      expect(second).not.toBe(first);
      expect(more).toContain('3');

      // the same files the day after that are no news
      vi.spyOn(Date, 'now').mockReturnValue(now + 2 * DAY);
      await mover.run();
      expect(unknown()).toEqual([[second, more]]);
    });

    it('does not forget a changed file of today, nor with another mode', async () => {
      const key = onDisk(`${TODAY}/${newName()}`, 'picture');
      storage.state.beforeStore = () => appendFileSync(file(key), 'more');
      await transfer().run();
      expect(status()).toMatchObject({ mismatched: 1 });
      storage.state.beforeStore = undefined;
      // the same size again, and old enough to be looked at
      onDisk(key, 'pictura');
      await transfer().run();
      expect(status()).toMatchObject({ mismatched: 1 });
      mode(`copy\n${OLD.replaceAll('/', '-')}`);
      await transfer().run();
      mode('copy\nolder-than=30');
      await transfer().run();
      expect(status()).toMatchObject({ mismatched: 1 });
      rmSync(file(key));
      mode('copy');
      await transfer().run();
      expect(status()).toMatchObject({ mismatched: 0 });
    });

    it('takes no file above 1 GiB and none from the future', async () => {
      const big = onDisk(`${OLD}/${newName('mp4')}`);
      truncateSync(file(big), GIB + 1);
      const at = new Date(Date.now() - HOUR);
      utimesSync(file(big), at, at);
      onDisk(`${OLD}/${newName()}`, 'later', -HOUR);
      await transfer().run();
      expect(puts()).toEqual([]);
      expect(status()).toMatchObject({ unknown: 2, waiting: 0 });
    });

    it('reports a file that has changed while it was sent', async () => {
      const key = onDisk(`${OLD}/${newName()}`, 'picture');
      storage.state.beforeStore = () => appendFileSync(file(key), 'more');
      await transfer().run();
      expect(status()).toMatchObject({ mismatched: 1 });
      expect(status().alerts.mismatched).toMatch(/1/);
      storage.state.beforeStore = undefined;
      await transfer().run();
      expect(status()).toMatchObject({ mismatched: 1 });
      expect(stored(key)).toBe('picture');
    });

    it('never replaces another object of the same name', async () => {
      const key = onDisk(`${OLD}/${newName()}`, 'picture');
      storage.put(key, 'something else');
      await transfer().run();
      await transfer().run();
      expect(puts()).toEqual([]);
      expect(stored(key)).toBe('something else');
      expect(status()).toMatchObject({ mismatched: 1, waiting: 0 });
      // the names open the files, so an alert has only the number
      expect(JSON.stringify(status().alerts)).not.toContain(key);
    });

    it('reports an empty object next to a file, and keeps both', async () => {
      const key = onDisk(`${OLD}/${newName()}`, 'picture');
      storage.put(key, '');
      await transfer().run();
      expect(puts()).toEqual([]);
      expect(existsSync(file(key))).toBe(true);
      expect(status()).toMatchObject({ halfRemoved: 1, waiting: 0 });
      expect(status().alerts.halfRemoved).toBeTruthy();
    });

    it.each([
      ['the sum is refused', 400, 'BadDigest'],
      ['somebody else is writing it', 409, 'ConditionalRequestConflict'],
      ['the storage fails', 500, 'InternalError'],
      ['the key is refused', 403, 'AccessDenied'],
    ])('tries again later when %s', async (_name, code, body) => {
      const key = onDisk(`${OLD}/${newName()}`, 'picture');
      storage.state.intercept = (req, res) => {
        if (req.method !== 'PUT') return false;
        req.resume();
        req.on('end', () =>
          res.writeHead(code).end(`<Error><Code>${body}</Code></Error>`)
        );
        return true;
      };
      await transfer().run();
      expect(status()).toMatchObject({ waiting: 1 });
      expect(JSON.stringify(status())).not.toMatch(/X-Amz|test-access/);
      storage.state.intercept = undefined;
      await transfer().run();
      expect(stored(key)).toBe('picture');
      expect(status()).toMatchObject({ waiting: 0 });
    });

    it('takes a broken connection for a failure', async () => {
      const key = onDisk(`${OLD}/${newName()}`, 'picture');
      storage.state.intercept = (req) =>
        req.method === 'PUT' && !!req.socket.destroy();
      await transfer().run();
      expect(status()).toMatchObject({ waiting: 1 });
      storage.state.intercept = undefined;
      await transfer().run();
      expect(stored(key)).toBe('picture');
    });

    it('takes 412 for a file that is already there', async () => {
      const key = onDisk(`${OLD}/${newName()}`, 'picture');
      storage.state.beforeStore = () => {
        if (!storage.objects.has(key)) storage.put(key, 'picture');
      };
      await transfer().run();
      await transfer().run();
      expect(puts()).toHaveLength(1);
      expect(status()).toMatchObject({ waiting: 0, mismatched: 0 });
    });

    it('gives up early when the storage is down and tells after half an hour', async () => {
      for (let i = 0; i < 30; i++) onDisk(`${OLD}/${newName()}`);
      storage.fail(503);
      await expect(transfer().run()).resolves.toEqual({ more: false });
      expect(storage.requests.length).toBeLessThan(20);
      expect(status().alerts).toEqual({});
      const failingSince = Date.parse(status().failingSince);
      vi.spyOn(Date, 'now').mockReturnValue(failingSince + 31 * 60_000);
      await transfer().run();
      expect(status().alerts.unavailable).toBeTruthy();
      vi.restoreAllMocks();
      storage.state.intercept = undefined;
      await transfer().run();
      expect(status()).toMatchObject({ alerts: {}, waiting: 0 });
    });

    it('tells about a file that has waited for two hours', async () => {
      const key = onDisk(`${OLD}/${newName()}`, 'picture');
      chmodSync(file(key), 0);
      await transfer().run();
      // the wait begins with the mode, not with the age of the file
      expect(status()).toMatchObject({ waiting: 1, alerts: {} });
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 2 * HOUR + 60_000);
      await transfer().run();
      expect(status().alerts.waiting).toMatch(/1/);
      // the other word in the file does not begin the wait again
      mode('move');
      await transfer().run();
      expect(status().alerts.waiting).toMatch(/1/);
      mode('off');
      await transfer().run();
      expect(status().alerts).toEqual({});
      mode('copy');
      await transfer().run();
      expect(status().alerts.waiting).toBeUndefined();
    });

    it('does not send faster than it may', async () => {
      onDisk(`${OLD}/${newName()}`, 'a'.repeat(200_000));
      onDisk(`${OLD}/${newName()}`, 'b'.repeat(200_000));
      const startedAt = Date.now();
      await transfer({ bytesPerSecond: 400_000 }).run();
      expect(Date.now() - startedAt).toBeGreaterThan(800);
      expect(storage.objects.size).toBe(2);
    });

    it('goes on from where it was stopped', async () => {
      const days = [70, 69, 68].map((ago) => folderOf(Date.now() - ago * DAY));
      const keys = days.map((day) => onDisk(`${day}/${newName()}`));
      await expect(transfer({ sliceMs: 0 }).run()).resolves.toEqual({
        more: true,
      });
      expect(storage.objects.size).toBe(1);
      expect(status().unchecked).toBe(2);
      // a new process
      let more = true;
      for (let i = 0; more && i < 5; i++) {
        ({ more } = await transfer({ sliceMs: 0 }).run());
      }
      expect([...storage.objects.keys()].sort()).toEqual(keys.sort());
      expect(puts()).toHaveLength(3);
    });

    it('starts again when its notes are damaged', async () => {
      const key = onDisk(`${OLD}/${newName()}`);
      writeFileSync(join(config, 'status.json'), '{"full":');
      await transfer().run();
      expect(storage.objects.has(key)).toBe(true);
      expect(status().waiting).toBe(0);
    });

    it('looks at every day once in 24 hours', async () => {
      const mover = transfer();
      await mover.run();
      const key = onDisk(`${OLD}/${newName()}`);
      await mover.run();
      expect(storage.objects.has(key)).toBe(false);
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + DAY);
      await mover.run();
      expect(storage.objects.has(key)).toBe(true);
    });
  });

  // An error of a stream that nobody listens to ends the whole process
  describe('a stream that breaks', () => {
    const KEY = `${OLD}/${'0f'.repeat(16)}.jpg`;
    const sums = { size: 200_000, md5: '', sha256: '', mtime: 1 };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

    it('fails the sending at once when the disk fails', async () => {
      const broken = Readable.from(
        (async function* () {
          yield Buffer.alloc(100_000);
          throw Object.assign(new Error('EIO'), { code: 'EIO' });
        })()
      );
      const startedAt = Date.now();
      await expect(
        storeNewObject(KEY, broken, sums, 60_000)
      ).rejects.toMatchObject({ code: 'OBJECT_STORAGE_UNAVAILABLE' });
      expect(Date.now() - startedAt).toBeLessThan(2_000);
      await settle();
      expect(storage.objects.has(KEY)).toBe(false);
    });

    it('can break before, during and after the sending is stopped', async () => {
      for (const delay of [0, 1, 5, 20]) {
        const controller = new AbortController();
        const slow = new Readable({ read() {} });
        slow.push(Buffer.alloc(1_000));
        const sending = storeNewObject(
          KEY,
          slow,
          sums,
          60_000,
          controller.signal
        );
        setTimeout(() => controller.abort(), delay);
        await expect(sending).rejects.toThrow();
        slow.emit('error', new Error('late'));
      }
      await settle();
    });
  });

  describe('lock', () => {
    beforeEach(() => mode('copy'));

    it('lets one pass run at a time', async () => {
      for (let i = 0; i < 8; i++) onDisk(`${OLD}/${newName()}`);
      await Promise.all([transfer().run(), transfer().run()]);
      expect(puts()).toHaveLength(8);
      expect(await ioRedis.get(LOCK)).toBeFalsy();
    });

    it('stops a pass that has lost it and leaves the lock of the other', async () => {
      const log = vi.spyOn(console, 'error').mockReturnValue(undefined);
      for (let i = 0; i < 20; i++) onDisk(`${OLD}/${newName()}`);
      storage.state.afterStore = async () => {
        await ioRedis.set(LOCK, 'other', 'PX', 60_000);
        await new Promise((resolve) => setTimeout(resolve, 100));
      };
      await transfer({ lockRenewMs: 20 }).run();
      expect(storage.objects.size).toBeLessThanOrEqual(4);
      expect(log.mock.calls.flat().join()).toContain('stops');
      expect(await ioRedis.get(LOCK)).toBe('other');
      expect(existsSync(join(config, 'status.json'))).toBe(false);
    });

    it('does no harm when two passes run without it', async () => {
      const keys = Array.from({ length: 12 }, () =>
        onDisk(`${OLD}/${newName()}`)
      );
      vi.spyOn(ioRedis, 'set').mockResolvedValue('OK');
      vi.spyOn(ioRedis, 'eval').mockResolvedValue(1);
      await Promise.all([transfer().run(), transfer().run()]);
      for (const key of keys) expect(stored(key)).toBe(`body of ${key}`);
    });
  });

  describe.each([
    ['hangs', () => new Promise<never>(() => undefined)],
    ['fails', () => Promise.reject(new Error('redis://secret@host'))],
  ])('Redis that %s', (_name, broken) => {
    const limited = () => transfer({ redisTimeoutMs: 50 });
    beforeEach(() => mode('copy'));

    it('does not hold a pass that has not begun', async () => {
      onDisk(`${OLD}/${newName()}`);
      vi.spyOn(ioRedis, 'set').mockImplementation(broken as any);
      await expect(limited().run()).rejects.toThrow('Redis');
      expect(storage.requests).toEqual([]);
    });

    it.each(['scan', 'get'] as const)(
      'stops a pass in the middle, on "%s"',
      async (command) => {
        const key = onDisk(`${OLD}/${newName()}`, 'picture');
        vi.spyOn(ioRedis, command).mockImplementation(broken as any);
        await expect(limited().run()).resolves.toEqual({ more: false });
        expect(puts()).toEqual([]);
        expect(existsSync(file(key))).toBe(true);
        expect(status().failingSince).toBeTruthy();
        expect(JSON.stringify(status())).not.toContain('secret');
        vi.restoreAllMocks();
        await transfer().run();
        expect(stored(key)).toBe('picture');
      }
    );
  });

  // removeFile is the only one that decides that a file is gone
  describe('a file removed meanwhile', () => {
    let remover: LocalStorage;
    const remove = (key: string) =>
      remover.removeFile(`https://app.example.test/uploads/${key}`);
    const isGone = (key: string) => {
      expect(existsSync(file(key))).toBe(false);
      expect(storage.objects.get(key)?.body).toHaveLength(0);
    };

    beforeEach(() => {
      mode('copy');
      remover = new LocalStorage(uploads);
    });

    describe.each([
      ['a storage that obeys If-None-Match', false],
      ['a storage that does not', true],
    ])('%s', (_name, ignores) => {
      beforeEach(() => {
        storage.state.ignoresIfNoneMatch = ignores;
      });

      it('stays removed when it goes before the copy arrives', async () => {
        const key = onDisk(`${OLD}/${newName()}`, 'picture');
        storage.state.beforeStore = async (_key, body) => {
          if (body.length) await remove(key);
        };
        await transfer().run();
        isGone(key);
      });

      it('stays removed when it goes right after the copy', async () => {
        const key = onDisk(`${OLD}/${newName()}`, 'picture');
        storage.state.afterStore = async (_key, body) => {
          if (body.length) await remove(key);
        };
        await transfer().run();
        isGone(key);
      });

      it('stays removed when it goes before the file is opened', async () => {
        const key = onDisk(`${OLD}/${newName()}`, 'picture');
        let removed = false;
        storage.state.intercept = (req) => {
          // the list of the day has been asked for, nothing has been sent
          if (req.method === 'GET' && !removed) {
            removed = true;
            rmSync(file(key));
          }
          return false;
        };
        await transfer().run();
        await remove(key);
        await transfer().run();
        isGone(key);
      });

      it('stays removed when the pass dies between sending and checking', async () => {
        const key = onDisk(`${OLD}/${newName()}`, 'picture');
        storage.state.beforeStore = async (_key, body) => {
          if (body.length) await remove(key);
        };
        const get = ioRedis.get.bind(ioRedis);
        vi.spyOn(ioRedis, 'get').mockImplementation((async (name: string) => {
          if (name === removedObjectKey(key) && (await get(name))) {
            throw new Error('the process is gone');
          }
          return get(name);
        }) as any);
        await transfer().run();
        vi.restoreAllMocks();
        storage.state.beforeStore = undefined;
        expect(stored(key)).toBe(ignores ? 'picture' : '');

        await transfer().run();
        isGone(key);
      });
    });

    it('is finished also in the mode off', async () => {
      const key = `${OLD}/${newName()}`;
      storage.put(key, 'picture');
      await ioRedis.set(removedObjectKey(key), Date.now(), 'EX', 1000);
      mode('off');
      await transfer().run();
      isGone(key);
    });

    it('is not sent when it is marked and still on the disk', async () => {
      const key = onDisk(`${OLD}/${newName()}`, 'picture');
      await ioRedis.set(removedObjectKey(key), Date.now(), 'EX', 1000);
      await transfer().run();
      expect(puts()).toEqual([]);
      expect(status()).toMatchObject({ waiting: 0 });
    });

    it('stays when restore-object has brought it back on the same day', async () => {
      const key = onDisk(`${OLD}/${newName()}`, 'picture');
      await remove(key);
      storage.objects.set(key, {
        body: Buffer.from('picture'),
        headers: { 'x-amz-meta-restored-at': '2027-01-02T10:00:00Z' },
        storedAt: new Date(Date.now() + 1000),
      });
      await transfer().run();
      expect(stored(key)).toBe('picture');

      // and is removed once more: the mark is newer than the restored object
      storage.objects.get(key)!.storedAt = new Date(Date.now() - 2 * HOUR);
      await ioRedis.set(removedObjectKey(key), Date.now(), 'EX', 1000);
      await transfer().run();
      isGone(key);
    });

    it('does not stop the others when it cannot be finished', async () => {
      const bad = `${OLD}/${newName()}`;
      const good = `${OLD}/${newName()}`;
      for (const key of [bad, good]) {
        storage.put(key, 'picture');
        await ioRedis.set(removedObjectKey(key), Date.now(), 'EX', 1000);
      }
      const fresh = onDisk(`${TODAY}/${newName()}`);
      storage.state.intercept = (req, res) =>
        req.method === 'HEAD' &&
        req.url!.includes(bad) &&
        !!res.writeHead(403).end();
      await transfer().run();
      isGone(good);
      expect(storage.objects.has(fresh)).toBe(true);
      // and it is not forgotten
      expect(status().failingSince).toBeTruthy();
      storage.state.intercept = undefined;
      await transfer().run();
      isGone(bad);
      expect(status().failingSince).toBeUndefined();
    });

    it('is asked about for an hour, and not all day', async () => {
      const key = `${OLD}/${newName()}`;
      await remove(key);
      const mover = transfer();
      await mover.run();
      await ioRedis.set(
        removedObjectKey(key),
        Date.now() - 2 * HOUR,
        'EX',
        1000
      );
      await mover.run();
      const heads = () =>
        storage.requests.filter(({ method }) => method === 'HEAD').length;
      const before = heads();
      expect(before).toBeGreaterThan(0);
      await mover.run();
      expect(heads()).toBe(before);
    });

    it('is not an emptied file when nobody has removed it', async () => {
      // the file has left the disk, as it does in the mode move
      const key = onDisk(`${OLD}/${newName()}`, 'picture');
      await transfer().run();
      rmSync(file(key));
      await transfer().run();
      expect(stored(key)).toBe('picture');
    });
  });
});
