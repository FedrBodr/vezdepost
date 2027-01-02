import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import compression from 'compression';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startObjectStorage } from '@gitroom/helpers/utils/object.storage.test.server';
import { ObjectStorageDelivery } from '@gitroom/nestjs-libraries/upload/object.storage.delivery';
import { LocalStorage } from '@gitroom/nestjs-libraries/upload/local.storage';
import * as reads from '@gitroom/nestjs-libraries/upload/object.storage.reads';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { UploadsController } from './uploads.controller';

const KEY = `2027/01/02/${'0f'.repeat(16)}.jpg`;
const body = Buffer.from('0123456789');
const MODIFIED = 'Sat, 02 Jan 2027 08:00:00 GMT';
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'none'; script-src 'none'; frame-ancestors 'none'; sandbox",
};

describe('serving uploads from the object storage', () => {
  let storage: Awaited<ReturnType<typeof startObjectStorage>>;
  let app: INestApplication;
  let delivery: ObjectStorageDelivery;
  let origin: string;
  let uploads: string;

  const get = (
    key = KEY,
    headers: Record<string, string> = {},
    method = 'GET'
  ) => fetch(`${origin}/uploads/${key}`, { method, headers });
  const bare = (response: Response) =>
    Object.fromEntries(
      [...response.headers].filter(
        ([name]) => !['date', 'connection', 'keep-alive'].includes(name)
      )
    );

  beforeEach(async () => {
    storage = await startObjectStorage();
    storage.configure();
    storage.put(KEY, body, {
      ETag: '"etag-1"',
      'x-amz-meta-mtime': String(Date.parse(MODIFIED) / 1000),
    });
    uploads = mkdtempSync(join(tmpdir(), 'postiz-serve-'));
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
    vi.spyOn(reads, 'syncObjectReads').mockResolvedValue(undefined);
    delivery = new ObjectStorageDelivery();
    // vitest does not emit the types of the constructor
    Reflect.defineMetadata(
      'design:paramtypes',
      [ObjectStorageDelivery],
      UploadsController
    );
    const module = await Test.createTestingModule({
      controllers: [UploadsController],
      providers: [{ provide: ObjectStorageDelivery, useValue: delivery }],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.enableCors({ origin: ['https://app.example.test'], credentials: true });
    app.use(compression());
    await app.listen(0, '127.0.0.1');
    origin = await app.getUrl();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await storage.stop();
    await app.close();
    rmSync(uploads, { recursive: true, force: true });
  });

  const common = {
    ...SECURITY,
    'cache-control': 'public, max-age=3600',
    etag: '"etag-1"',
    'last-modified': MODIFIED,
  };

  it('sends the whole file with its own headers only', async () => {
    const response = await get(KEY, { Origin: 'https://app.example.test' });
    expect(response.status).toBe(200);
    expect(bare(response)).toEqual({
      ...common,
      'accept-ranges': 'bytes',
      'content-type': 'image/jpeg',
      'content-length': '10',
    });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(body);
  });

  it('answers HEAD without reading the file', async () => {
    const response = await get(KEY, {}, 'HEAD');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe('10');
    expect(storage.requests.map(({ method }) => method)).toEqual(['HEAD']);
  });

  it.each([
    ['bytes=0-0', '0', 'bytes 0-0/10'],
    ['bytes=5-', '56789', 'bytes 5-9/10'],
    ['bytes=-5', '56789', 'bytes 5-9/10'],
    ['bytes=-50', '0123456789', 'bytes 0-9/10'],
    ['bytes=8-50', '89', 'bytes 8-9/10'],
  ])('sends the range %s', async (range, text, contentRange) => {
    const response = await get(KEY, { Range: range });
    expect(response.status).toBe(206);
    expect(bare(response)).toEqual({
      ...common,
      'content-type': 'image/jpeg',
      'content-length': String(text.length),
      'content-range': contentRange,
    });
    await expect(response.text()).resolves.toBe(text);
  });

  it.each(['bytes=10-', 'bytes=10-12', 'bytes=5-3', 'bytes=-0', 'bytes=x'])(
    'refuses the range %s',
    async (range) => {
      const response = await get(KEY, { Range: range });
      expect(response.status).toBe(416);
      expect(response.headers.get('content-range')).toBe('bytes */10');
      expect(storage.requests.map(({ method }) => method)).toEqual(['HEAD']);
    }
  );

  it.each(['bytes=0-1,4-5', 'lines=0-1'])(
    'sends the whole file for the range %s',
    async (range) => {
      const response = await get(KEY, { Range: range });
      expect(response.status).toBe(200);
      await expect(response.text()).resolves.toBe('0123456789');
    }
  );

  it.each([
    [{ 'If-None-Match': '"etag-1"' }, 304],
    [{ 'If-None-Match': 'W/"etag-1"' }, 304],
    [{ 'If-None-Match': '"other", "etag-1"' }, 304],
    [{ 'If-None-Match': '*' }, 304],
    [{ 'If-None-Match': '"other"' }, 200],
    [{ 'If-Modified-Since': MODIFIED }, 304],
    [{ 'If-Modified-Since': 'Sat, 02 Jan 2027 07:00:00 GMT' }, 200],
    [{ 'If-None-Match': '"etag-1"', 'If-Modified-Since': MODIFIED }, 304],
    [{ 'If-None-Match': '"other"', 'If-Modified-Since': MODIFIED }, 200],
    [{ Range: 'bytes=0-1', 'If-Range': '"etag-1"' }, 206],
    [{ Range: 'bytes=0-1', 'If-Range': MODIFIED }, 206],
    [{ Range: 'bytes=0-1', 'If-Range': '"other"' }, 200],
    [{ Range: 'bytes=0-1', 'If-Range': 'W/"etag-1"' }, 200],
  ])('answers %j with %i', async (headers, status) => {
    const response = await get(KEY, headers as any);
    expect(response.status).toBe(status);
    if (status === 304) {
      expect(bare(response)).toEqual(common);
      await expect(response.text()).resolves.toBe('');
      expect(storage.requests.map(({ method }) => method)).toEqual(['HEAD']);
    } else {
      await response.text();
    }
  });

  it.each([
    ['jpeg', 'image/jpeg'],
    ['png', 'image/png'],
    ['gif', 'image/gif'],
    ['webp', 'image/webp'],
    ['avif', 'image/avif'],
    ['bmp', 'image/bmp'],
    ['tif', 'image/tiff'],
    ['tiff', 'image/tiff'],
    ['mp4', 'video/mp4'],
    ['mp3', 'application/octet-stream'],
    ['ogg', 'application/octet-stream'],
  ])('sends .%s as %s', async (extension, type) => {
    const key = KEY.replace('jpg', extension);
    storage.put(key, body, { 'Content-Type': 'text/html' });
    const response = await get(key);
    expect(response.headers.get('content-type')).toBe(type);
    await response.text();
  });

  it.each([
    ['a deleted file', KEY, ''],
    ['no such file', KEY.replace('jpg', 'png'), undefined],
  ])('answers 404 for %s', async (_name, key, content) => {
    if (content !== undefined) storage.put(key, content);
    const response = await get(key);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toMatch(/NoSuchKey/);
    expect(Object.keys(bare(response))).not.toContain('x-powered-by');
  });

  it('answers 404 when the file is deleted after the first look', async () => {
    storage.state.intercept = (req) => {
      if (req.method === 'GET') storage.put(KEY, '');
      return false;
    };
    expect((await get()).status).toBe(404);
  });

  it.each([
    'other/file.jpg',
    KEY.replace('.jpg', '.html'),
    `2027/01/02/..%2F..%2F..%2F${KEY}`,
    `%2e%2e/${KEY}`,
    `${KEY}/more`,
    '',
  ])('asks the storage nothing for /uploads/%s', async (key) => {
    expect((await get(key)).status).toBe(404);
    expect(storage.requests).toEqual([]);
  });

  it('answers 404 and asks nothing without the variables', async () => {
    for (const name of ['ENDPOINT', 'REGION', 'BUCKET']) {
      vi.stubEnv(`OBJECT_STORAGE_${name}`, '');
    }
    vi.stubEnv('OBJECT_STORAGE_ACCESS_KEY', '');
    vi.stubEnv('OBJECT_STORAGE_SECRET_KEY', '');
    expect((await get()).status).toBe(404);
    expect(storage.requests).toEqual([]);
  });

  it.each([403, 500])(
    'answers 503 when the storage says %i',
    async (status) => {
      const counter = reads.objectReadsKey(
      `failures:${new Date().toISOString().slice(0, 10)}`
    );
    const before = Number(await ioRedis.get(counter)) || 0;
      storage.fail(status);
      const response = await get();
      expect(response.status).toBe(503);
      expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(Number(await ioRedis.get(counter))).toBe(before + 1);
    }
  );

  // the file never ends, the storage sends what the client takes
  const endless = (size = 50 * 1024 ** 3) => {
    const state = { closed: 0, sent: 0 };
    storage.state.intercept = (req, res) => {
      const headers = { 'Content-Length': size, ETag: '"etag-1"' };
      if (req.method === 'HEAD') {
        res.writeHead(200, headers).end();
        return true;
      }
      if (req.method !== 'GET') return false;
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes 0-${size - 1}/${size}`,
      });
      const chunk = Buffer.alloc(64 * 1024);
      const send = () => {
        do state.sent += chunk.length;
        while (!res.destroyed && res.write(chunk));
      };
      res.on('drain', send);
      res.on('close', () => state.closed++);
      send();
      return true;
    };
    return state;
  };

  it('stops reading when the client is gone', async () => {
    const source = endless();
    const controller = new AbortController();
    const response = await fetch(`${origin}/uploads/${KEY}`, {
      signal: controller.signal,
    });
    await response.body!.getReader().read();
    controller.abort();
    await vi.waitFor(() => expect(source.closed).toBe(1));
    expect(delivery.reading).toBe(0);
  });

  it('stops reading when the client takes nothing', async () => {
    delivery.silenceMs = 200;
    const source = endless();
    const url = new URL(origin);
    const socket = connect(Number(url.port), url.hostname);
    socket.pause();
    socket.write(`GET /uploads/${KEY} HTTP/1.1\r\nHost: test\r\n\r\n`);
    await vi.waitFor(() => expect(source.closed).toBe(1), { timeout: 3_000 });
    expect(delivery.reading).toBe(0);
    socket.destroy();
  });

  it('breaks the answer off when the storage goes silent', async () => {
    delivery.silenceMs = 100;
    storage.state.intercept = (req, res) => {
      if (req.method !== 'GET') return false;
      res.writeHead(206, {
        'Content-Length': 10,
        'Content-Range': 'bytes 0-9/10',
      });
      res.write('01234');
      return true;
    };
    const response = await get();
    expect(response.status).toBe(200);
    await expect(response.text()).rejects.toThrow();
  });

  const open = (onResponse?: (status: number) => void) => {
    const call = request(`${origin}/uploads/${KEY}`, { agent: false });
    call.on('error', () => undefined);
    const answered = new Promise<number>((done) =>
      call.on('response', (response) => {
        onResponse?.(response.statusCode!);
        done(response.statusCode!);
      })
    );
    call.end();
    return { call, answered };
  };
  const hold = async (count: number) => {
    const held = Array.from({ length: count }, () => open());
    await Promise.all(held.map(({ answered }) => answered));
    return held;
  };

  it('serves a page of 60 pictures asked for at once', async () => {
    let now = 0;
    let most = 0;
    storage.state.intercept = (req, res) => {
      if (req.method !== 'GET') return false;
      most = Math.max(most, ++now);
      setTimeout(() => {
        now--;
        res
          .writeHead(206, {
            'Content-Length': 10,
            'Content-Range': 'bytes 0-9/10',
          })
          .end(body);
      }, 20);
      return true;
    };
    const answers = await Promise.all(
      Array.from({ length: 60 }, async () => {
        const response = await get();
        return `${response.status} ${await response.text()}`;
      })
    );
    expect(new Set(answers)).toEqual(new Set(['200 0123456789']));
    expect(most).toBeLessThanOrEqual(20);
    expect(delivery.reading).toBe(0);
  });

  it('waits for a place no longer than it may, and deleting still works', async () => {
    delivery.waitMs = 300;
    endless();
    const held = await hold(20);
    const started = Date.now();
    const response = await get();
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBeTruthy();
    await expect(
      new LocalStorage(uploads).removeFile(
        `https://app.example.test/uploads/${KEY}`
      )
    ).resolves.toBe(true);

    for (const { call } of held) call.destroy();
    await vi.waitFor(() => expect(delivery.reading).toBe(0));
    storage.state.intercept = undefined;
    storage.put(KEY, body);
    expect((await get()).status).toBe(200);
  });

  it('gives a free place to the one who waits', async () => {
    endless();
    const [first, ...held] = await hold(20);
    const waiting = open();
    await vi.waitFor(() => expect(delivery.waiting).toBe(1));
    first.call.destroy();
    await expect(waiting.answered).resolves.toBe(200);
    expect(delivery.reading).toBe(20);
    for (const { call } of [waiting, ...held]) call.destroy();
    await vi.waitFor(() => expect(delivery.reading).toBe(0));
  });

  it('forgets a client that left while it waited', async () => {
    endless();
    const held = await hold(20);
    const asked = storage.requests.length;
    const waiting = open();
    await vi.waitFor(() => expect(delivery.waiting).toBe(1));
    waiting.call.destroy();
    await vi.waitFor(() => expect(delivery.waiting).toBe(0));
    for (const { call } of held) call.destroy();
    await vi.waitFor(() => expect(delivery.reading).toBe(0));
    expect(storage.requests).toHaveLength(asked);
  });

  it('refuses at once when 100 are waiting already', async () => {
    endless();
    const held = await hold(20);
    const waiting = Array.from({ length: 100 }, () => open());
    await vi.waitFor(() => expect(delivery.waiting).toBe(100));
    const response = await get();
    expect(response.status).toBe(503);
    expect(delivery.waiting).toBe(100);
    for (const { call } of [...waiting, ...held]) call.destroy();
    await vi.waitFor(() => expect(delivery.reading).toBe(0));
  });

  it('stops an address and a file over the daily limit, and only them', async () => {
    const other = KEY.replace('jpg', 'png');
    storage.put(other, body);
    vi.stubEnv('OBJECT_STORAGE_ADDRESS_DAILY_GB', String(15 / 1024 ** 3));
    vi.stubEnv('OBJECT_STORAGE_FILE_DAILY_GB', String(25 / 1024 ** 3));
    const from = (address: string, key = KEY) =>
      get(key, { 'X-Forwarded-For': `${address}, 10.0.0.1` });
    const suffix = Math.floor(Math.random() * 1e6);
    const unique = (name: string) => `${name}-${suffix}`;
    const statuses = async (...calls: Array<[string, string?]>) => {
      const result = [];
      for (const [address, key] of calls) {
        const response = await from(unique(address), key);
        await response.text();
        result.push(response.status);
      }
      return result;
    };
    // the file is new for every run of the test
    const mine = `2027/01/02/${suffix.toString(16).padStart(32, '0')}.jpg`;
    storage.put(mine, body);
    expect(
      await statuses(
        ['a', mine],
        ['a', other],
        ['a', other], // 20 bytes: over the limit of the address
        ['b', mine],
        ['c', mine], // 30 bytes: over the limit of the file
        ['d', mine],
        ['d', other]
      )
    ).toEqual([200, 200, 429, 200, 200, 429, 200]);
    storage.requests.length = 0;
    const response = await from(unique('a'), other);
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(80_000);
    expect(storage.requests).toEqual([]);
  });

  it('never stops for the month', async () => {
    vi.stubEnv('OBJECT_STORAGE_MONTHLY_READ_GB', String(1 / 1024 ** 3));
    for (let index = 0; index < 3; index++) {
      const response = await get();
      await response.text();
      expect(response.status).toBe(200);
    }
  });
});
