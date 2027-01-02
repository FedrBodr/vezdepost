import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { IncomingMessage, request } from 'node:http';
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
import { UploadsController, compressible } from './uploads.controller';

const KEY = `2027/01/02/${'0f'.repeat(16)}.jpg`;
const body = Buffer.from('0123456789');
const MODIFIED = 'Sat, 02 Jan 2027 08:00:00 GMT';
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'none'; script-src 'none'; frame-ancestors 'none'; sandbox",
};

const forgetAddress = async (address: string) => {
  for (const kind of ['address', 'requests'] as const) {
    await ioRedis.del(reads.servedKey(kind, address));
  }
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
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
    vi.spyOn(reads, 'syncObjectReads').mockResolvedValue(undefined);
    // the Redis of the specs is a map in memory
    (ioRedis as any).data.clear();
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
    app.use(compression({ filter: compressible }));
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
    ['bytes= 2 - 3', '23', 'bytes 2-3/10'],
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

  it.each(['mp3', 'bmp'])(
    'never compresses a .%s, whole or in part',
    async (extension) => {
      const key = KEY.replace('jpg', extension);
      const sound = Buffer.alloc(5_000, 'sound ');
      storage.put(key, sound);
      const compressed = { 'Accept-Encoding': 'gzip, br' };
      const whole = await get(key, compressed);
      expect(whole.headers.get('content-encoding')).toBeNull();
      expect(whole.headers.get('vary')).toBeNull();
      expect(whole.headers.get('content-length')).toBe('5000');
      expect(Buffer.from(await whole.arrayBuffer())).toEqual(sound);
      const part = await get(key, { ...compressed, Range: 'bytes=1000-3999' });
      expect(part.status).toBe(206);
      expect(part.headers.get('content-encoding')).toBeNull();
      expect(part.headers.get('content-length')).toBe('3000');
      expect(Buffer.from(await part.arrayBuffer())).toEqual(
        sound.subarray(1000, 4000)
      );
    }
  );

  it('leaves the compression of the other answers alone', () => {
    expect(readFileSync(join(__dirname, '../../main.ts'), 'utf8')).toContain(
      'compression({ filter: compressible })'
    );
    const res = { getHeader: () => 'application/json' } as any;
    expect(compressible({ path: '/posts' } as any, res)).toBe(true);
    expect(compressible({ path: '/uploads/a' } as any, res)).toBe(false);
  });

  it('asks the storage about a missing file once a minute', async () => {
    const missing = KEY.replace('jpg', 'webp');
    for (let index = 0; index < 5; index++) {
      expect((await get(missing)).status).toBe(404);
    }
    expect(storage.requests).toHaveLength(1);
    await ioRedis.del(reads.missingKey(missing));
    storage.put(missing, body);
    expect((await get(missing)).status).toBe(200);
  });

  it('stops an address after too many requests, whatever they get', async () => {
    vi.stubEnv('OBJECT_STORAGE_ADDRESS_DAILY_REQUESTS', '3');
    const address = `198.51.100.${Math.floor(Math.random() * 250)}`;
    await forgetAddress(address);
    const ask = (from: string, headers = {}) =>
      get(KEY, { 'X-Forwarded-For': from, ...headers });
    const statuses = [];
    for (let index = 0; index < 5; index++) {
      const response = await ask(address, { 'If-None-Match': '"etag-1"' });
      statuses.push(response.status);
    }
    expect(statuses).toEqual([304, 304, 304, 429, 429]);
    expect(storage.requests).toHaveLength(3);
    await forgetAddress('198.51.100.251');
    const other = await ask('198.51.100.251');
    expect(other.status).toBe(200);
    await other.text();
  });

  it('takes a whole IPv6 network for one address', async () => {
    vi.stubEnv('OBJECT_STORAGE_ADDRESS_DAILY_REQUESTS', '1');
    await forgetAddress('2001:db8:0:7::/64');
    await forgetAddress('2001:db8:0:8::/64');
    const status = async (from: string) => {
      const response = await get(KEY, { 'X-Forwarded-For': from });
      await response.text();
      return response.status;
    };
    expect(await status('2001:db8:0:7::1')).toBe(200);
    expect(await status('2001:db8:0:7:aaaa::2')).toBe(429);
    expect(await status('2001:db8:0:8::1')).toBe(200);
  });

  it('breaks the file off when the daily limit is reached in the middle', async () => {
    const source = endless();
    vi.stubEnv('OBJECT_STORAGE_ADDRESS_DAILY_GB', String(20 / 1024));
    const response = await get();
    expect(response.status).toBe(200);
    let received = 0;
    await expect(
      (async () => {
        for await (const chunk of response.body as any)
          received += chunk.length;
      })()
    ).rejects.toThrow();
    expect(received).toBeGreaterThan(16 * 1024 * 1024);
    expect(received).toBeLessThan(100 * 1024 * 1024);
    await vi.waitFor(() => expect(source.closed).toBe(1));
    expect((await get()).status).toBe(429);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('READONLY'))],
    ['stays silent', () => new Promise(() => undefined)],
  ])('answers 503 and frees the place when Redis %s', async (_name, answer) => {
    vi.spyOn(reads.redisDeadline, 'ms', 'get').mockReturnValue(50);
    const log = vi.mocked(console.error);
    vi.spyOn(ioRedis, 'get').mockImplementation(answer as any);
    vi.spyOn(ioRedis, 'incrby').mockImplementation(answer as any);
    const response = await get();
    expect(response.status).toBe(503);
    expect(delivery.reading).toBe(0);
    expect(storage.requests).toEqual([]);
    expect(String(log.mock.calls)).toMatch(/was not served: \w*Error/);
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
    KEY.replace('2027', '1999'),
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
      await reads.flushObjectReads();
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

  let opened = 0;
  const open = (address = `203.0.113.${opened++ % 250}`) => {
    const call = request(`${origin}/uploads/${KEY}`, {
      agent: false,
      headers: { 'X-Forwarded-For': address },
    });
    call.on('error', () => undefined);
    let stream: IncomingMessage;
    const answered = new Promise<number>((done) =>
      call.on('response', (response) => {
        stream = response;
        response.on('error', () => undefined);
        response.pause();
        done(response.statusCode!);
      })
    );
    call.end();
    return { call, answered, response: () => stream };
  };
  const hold = async (count: number) => {
    const held = Array.from({ length: count }, () => open());
    await Promise.all(held.map(({ answered }) => answered));
    return held;
  };

  it('serves a page of 60 pictures asked for at once', async () => {
    let now = 0;
    let most = 0;
    delivery.pauseMs = 60_000;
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
    // all of them come from one address
    expect(most).toBeLessThanOrEqual(8);
    expect(delivery.reading).toBe(0);
  });

  it('waits for a place no longer than it may, and deleting still works', async () => {
    const nginx = readFileSync(
      join(process.cwd(), 'var/docker/nginx.conf'),
      'utf8'
    );
    expect(
      Number(/proxy_read_timeout (\d+)s/.exec(nginx)?.[1]) * 1_000
    ).toBeGreaterThan(delivery.waitMs);
    delivery.waitMs = 300;
    delivery.pauseMs = 60_000;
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
    delivery.pauseMs = 60_000;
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
    delivery.pauseMs = 60_000;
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

  it('refuses at once when too many are waiting already', async () => {
    expect(delivery.maxWaiting).toBe(300);
    delivery.maxWaiting = 10;
    delivery.pauseMs = 60_000;
    endless();
    const held = await hold(20);
    const waiting = Array.from({ length: 10 }, () => open());
    await vi.waitFor(() => expect(delivery.waiting).toBe(10));
    const response = await get();
    expect(response.status).toBe(503);
    expect(delivery.waiting).toBe(10);
    for (const { call } of [...waiting, ...held]) call.destroy();
    await vi.waitFor(() => expect(delivery.reading).toBe(0));
  });

  it('keeps places for the others when one address takes all it can', async () => {
    delivery.pauseMs = 60_000;
    delivery.waitMs = 300;
    endless();
    const greedy = Array.from({ length: 20 }, () => open('192.0.2.1'));
    await vi.waitFor(() => expect(delivery.reading).toBe(8));
    await vi.waitFor(() => expect(delivery.waiting).toBe(12));
    const other = open('192.0.2.2');
    await expect(other.answered).resolves.toBe(200);
    expect(delivery.reading).toBe(9);
    for (const { call } of [...greedy, other]) call.destroy();
    await vi.waitFor(() => expect(delivery.reading).toBe(0));
    expect(delivery.waiting).toBe(0);
  });

  // a page with videos: the browser opens all of them, takes the beginning of
  // each and keeps the connections
  it('answers 30 clients of one address that stop reading half way', async () => {
    delivery.pauseMs = 50;
    endless();
    const videos = Array.from({ length: 30 }, () => open('192.0.2.3'));
    const statuses = await Promise.all(videos.map((video) => video.answered));
    expect(new Set(statuses)).toEqual(new Set([200]));
    await vi.waitFor(() => expect(delivery.reading).toBe(0));
    expect(delivery.paused).toBe(30);
    for (const { call } of videos) call.destroy();
    await vi.waitFor(() => expect(delivery.paused).toBe(0));
    expect(delivery.reading).toBe(0);
  });

  it('lets two greedy addresses take neither all places nor the whole queue', async () => {
    expect(delivery.maxWaiting).toBeGreaterThanOrEqual(
      4 * delivery.maxAddressOpen
    );
    delivery.maxAddressOpen = 10;
    delivery.maxWaiting = 40;
    delivery.pauseMs = 60_000;
    endless();
    const greedy = ['192.0.2.6', '192.0.2.7'].flatMap((address) =>
      Array.from({ length: 10 }, () => open(address))
    );
    await vi.waitFor(() => expect(delivery.reading).toBe(16));
    await vi.waitFor(() => expect(delivery.waiting).toBe(4));
    const others = Array.from({ length: 5 }, () => open());
    await vi.waitFor(() => expect(delivery.waiting).toBe(5));
    expect(delivery.reading).toBe(20);
    others[0].call.destroy();
    greedy[0].call.destroy();
    await Promise.all(others.slice(1).map((other) => other.answered)).then(
      (statuses) => expect(new Set(statuses)).toEqual(new Set([200]))
    );
    for (const { call } of [...greedy, ...others]) call.destroy();
    await vi.waitFor(() => expect(delivery.reading).toBe(0));
    expect(delivery.waiting).toBe(0);
  });

  it(
    'never reads more than 20 files at once, also when all clients go on together',
    { timeout: 20_000 },
    async () => {
      delivery.pauseMs = 30;
      endless();
      const clients = Array.from({ length: 30 }, (_, index) =>
        open(`192.0.2.${10 + (index % 5)}`)
      );
      await Promise.all(clients.map((client) => client.answered));
      await vi.waitFor(() => expect(delivery.paused).toBe(30));
      let most = 0;
      const watch = setInterval(() => {
        most = Math.max(most, delivery.reading);
      }, 1);
      const received = clients.map(() => 0);
      clients.forEach(({ response }, index) => {
        response().on('data', (chunk: Buffer) => {
          received[index] += chunk.length;
          most = Math.max(most, delivery.reading);
        });
        response().resume();
        // and some of them stop again
        if (index % 3 === 0) setTimeout(() => response().pause(), 100);
      });
      // everybody gets further than what was on the way already
      await vi.waitFor(
        () =>
          expect(
            Math.min(...received.filter((_, index) => index % 3))
          ).toBeGreaterThan(2 * 1024 * 1024),
        { timeout: 15_000 }
      );
      clearInterval(watch);
      expect(most).toBeLessThanOrEqual(20);
      for (const { call } of clients) call.destroy();
      await vi.waitFor(() =>
        expect(delivery.paused + delivery.reading).toBe(0)
      );
      expect(delivery.waiting).toBe(0);
    }
  );

  it('keeps no more files open than it may, and lets the next one in', async () => {
    expect([delivery.maxHeld, delivery.maxAddressHeld]).toEqual([100, 30]);
    delivery.maxHeld = 5;
    delivery.maxAddressHeld = 3;
    delivery.pauseMs = 20;
    endless();
    const one = Array.from({ length: 4 }, () => open('192.0.2.8'));
    await vi.waitFor(() => expect(delivery.paused).toBe(3));
    expect(delivery.waiting).toBe(1);
    const others = Array.from({ length: 3 }, () => open());
    await vi.waitFor(() => expect(delivery.paused).toBe(5));
    expect(delivery.waiting).toBe(2);
    for (const { call } of one.slice(0, 3)) call.destroy();
    await vi.waitFor(() => expect(delivery.waiting).toBe(0));
    await vi.waitFor(() => expect(delivery.paused).toBe(4));
    for (const { call } of [...one, ...others]) call.destroy();
    await vi.waitFor(() => expect(delivery.paused + delivery.reading).toBe(0));
  });

  // takes a little of its file every now and then
  const trickle = async (everyMs: number, address?: string) => {
    const client = open(address);
    await client.answered;
    const sip = setInterval(() => client.response().read(), everyMs);
    client.call.on('close', () => clearInterval(sip));
    return client;
  };

  it('lets go of the slowest client when somebody waits, and only then', async () => {
    delivery.maxHeld = 3;
    delivery.pauseMs = 20;
    delivery.maxIdleMs = 300;
    const source = endless();
    const slow = [];
    for (let index = 0; index < 3; index++) slow.push(await trickle(100));
    await new Promise((done) => setTimeout(done, 600));
    expect(source.closed).toBe(0);
    expect(delivery.paused + delivery.reading).toBe(3);

    const next = open();
    await expect(next.answered).resolves.toBe(200);
    await vi.waitFor(() => expect(source.closed).toBe(1));
    expect(delivery.paused + delivery.reading).toBe(3);
    for (const { call } of [...slow, next]) call.destroy();
    await vi.waitFor(() => expect(delivery.paused + delivery.reading).toBe(0));
  });

  it('takes the place of a client that is slow without a long pause', async () => {
    delivery.pauseMs = 200;
    endless();
    const slow = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        trickle(50, `192.0.2.${20 + (index % 4)}`)
      )
    );
    const next = open();
    await expect(next.answered).resolves.toBe(200);
    for (const { call } of [...slow, next]) call.destroy();
    await vi.waitFor(() => expect(delivery.paused + delivery.reading).toBe(0));
  });

  it(
    'lets a client go on while 20 others read fast and long',
    { timeout: 20_000 },
    async () => {
      delivery.pauseMs = 50;
      endless();
      const back = open('192.0.2.30');
      await back.answered;
      await vi.waitFor(() => expect(delivery.paused).toBe(1));
      const fast = Array.from({ length: 20 }, (_, index) =>
        open(`192.0.2.${31 + (index % 4)}`)
      );
      await Promise.all(fast.map(({ answered }) => answered));
      for (const { response } of fast) response().resume();
      let received = 0;
      back.response().on('data', (chunk) => (received += chunk.length));
      back.response().resume();
      await vi.waitFor(() => expect(received).toBeGreaterThan(20 * 1024 ** 2), {
        timeout: 15_000,
      });
      expect(delivery.reading).toBeLessThanOrEqual(20);
      for (const { call } of [back, ...fast]) call.destroy();
      await vi.waitFor(() =>
        expect(delivery.paused + delivery.reading).toBe(0)
      );
    }
  );

  it('lets the clients that go on in by their order, before the new ones', async () => {
    const queue = delivery as any;
    const order: string[] = [];
    const wait = (name: string, resumes: boolean) =>
      queue.inQueue(new EventEmitter(), name, resumes, () => {
        order.push(name);
        queue.startReading(name);
      });
    delivery.reading = 20;
    const all = [
      wait('new', false),
      wait('first', true),
      wait('second', true),
      wait('third', true),
    ];
    delivery.reading = 0;
    queue.admit();
    await Promise.all(all);
    expect(order).toEqual(['first', 'second', 'third', 'new']);
  });

  it('counts those who were turned away, but not those who left', async () => {
    const counter = reads.objectReadsKey(
      `turnedAway:${new Date().toISOString().slice(0, 10)}`
    );
    const counted = async () => {
      await reads.flushObjectReads();
      return Number(await ioRedis.get(counter)) || 0;
    };
    delivery.pauseMs = 60_000;
    delivery.waitMs = 200;
    endless();
    const held = await hold(20);
    const left = open();
    await vi.waitFor(() => expect(delivery.waiting).toBe(1));
    left.call.destroy();
    await vi.waitFor(() => expect(delivery.waiting).toBe(0));
    expect(await counted()).toBe(0);
    expect((await get()).status).toBe(503);
    expect(await counted()).toBe(1);
    for (const { call } of held) call.destroy();
    await vi.waitFor(() => expect(delivery.reading).toBe(0));
  });

  it('opens no more files for one address than it may', async () => {
    expect(delivery.maxAddressOpen).toBe(60);
    delivery.maxAddressOpen = 10;
    delivery.pauseMs = 20;
    endless();
    const videos = Array.from({ length: 10 }, () => open('192.0.2.4'));
    await Promise.all(videos.map((video) => video.answered));
    await expect(open('192.0.2.4').answered).resolves.toBe(503);
    const other = open('192.0.2.5');
    await expect(other.answered).resolves.toBe(200);
    for (const { call } of [...videos, other]) call.destroy();
  });

  it('stops an address and a file over the daily limit, and only them', async () => {
    const other = KEY.replace('jpg', 'png');
    storage.put(other, body);
    vi.stubEnv('OBJECT_STORAGE_ADDRESS_DAILY_GB', String(15 / 1024 ** 3));
    vi.stubEnv('OBJECT_STORAGE_FILE_DAILY_GB', String(25 / 1024 ** 3));
    const from = (address: string, key = KEY) =>
      get(key, { 'X-Forwarded-For': `${address}, 10.0.0.1` });
    const suffix = Math.floor(Math.random() * 1e6);
    const unique = (name: string) =>
      `2001:db8:${suffix.toString(16).slice(-4)}:${name}::1`;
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
