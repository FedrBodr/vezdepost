import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import FormData from 'form-data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InvalidMediaSourceError,
  MediaSourceOptions,
  MediaSourceStream,
  authorizeMediaSource,
  getMediaSourceMetadata,
  readMediaSourceBuffer,
  withMediaSourceRange,
  withMediaSourceStream,
} from './media.source';
import {
  ObjectStorageUnavailableError,
  onObjectFailure,
  onObjectRead,
  onObjectRequest,
  replaceObjectWithEmpty,
} from './object.storage';
import { startObjectStorage } from './object.storage.test.server';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, stat: vi.fn(actual.stat), open: vi.fn(actual.open) };
});

const KEY = `2027/01/02/${'0f'.repeat(16)}.jpg`;
const URL_OF_KEY = `https://app.example.test/uploads/${KEY}`;
const drain = async ({ stream }: MediaSourceStream) => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
};
const readStream = (path: string, options: MediaSourceOptions = {}) =>
  withMediaSourceStream(path, options, drain);
const readRange = (path: string) =>
  withMediaSourceRange(path, { start: 1, end: 3, totalSize: 7 }, drain);

describe('media source in two places', () => {
  let uploads: string;
  let storage: Awaited<ReturnType<typeof startObjectStorage>>;
  const onDisk = (body: string) => {
    mkdirSync(dirname(join(uploads, KEY)), { recursive: true });
    writeFileSync(join(uploads, KEY), body);
  };

  beforeEach(async () => {
    uploads = mkdtempSync(join(tmpdir(), 'postiz-two-places-'));
    storage = await startObjectStorage();
    storage.configure();
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await storage.stop();
    rmSync(uploads, { recursive: true, force: true });
  });

  it.each([
    ['the public URL', () => URL_OF_KEY],
    ['the path on the disk', () => join(uploads, KEY)],
    ['the path inside of the uploads', () => KEY],
  ])('reads a file that is only in the storage by %s', async (_name, path) => {
    storage.put(KEY, 'picture');
    await expect(authorizeMediaSource(path())).resolves.toBeUndefined();
    await expect(readMediaSourceBuffer(path())).resolves.toEqual(
      Buffer.from('picture')
    );
    await expect(readStream(path())).resolves.toEqual(Buffer.from('picture'));
    await expect(readRange(path())).resolves.toEqual(Buffer.from('ict'));
    await expect(getMediaSourceMetadata(path())).resolves.toEqual({
      size: 7,
      finalUrl: KEY,
      local: false,
    });
  });

  it('reports what it downloads from the storage, and nothing else', async () => {
    const counted: number[] = [];
    onObjectRead((bytes) => counted.push(bytes));
    let requests = 0;
    onObjectRequest(() => requests++);
    const total = () => counted.reduce((sum, bytes) => sum + bytes, 0);
    storage.put(KEY, 'picture');
    await authorizeMediaSource(URL_OF_KEY);
    expect(total()).toBe(0);
    await readRange(URL_OF_KEY);
    expect(total()).toBe(3);
    await readMediaSourceBuffer(URL_OF_KEY);
    expect(total()).toBe(10);
    expect(requests).toBe(3);
    onDisk('from disk');
    await readMediaSourceBuffer(URL_OF_KEY);
    await readMediaSourceBuffer('https://cdn.example.test/a.jpg', {
      fetchImpl: vi.fn().mockResolvedValue(new Response('remote')),
    });
    expect(total()).toBe(10);
  });

  it('reports every refusal of the storage, but not a missing file', async () => {
    const failures: unknown[] = [];
    onObjectFailure((status) => failures.push(status));
    await expect(authorizeMediaSource(URL_OF_KEY)).rejects.toThrow();
    expect(failures).toEqual([]);
    storage.fail(403);
    await expect(authorizeMediaSource(URL_OF_KEY)).rejects.toThrow();
    await expect(replaceObjectWithEmpty(KEY)).rejects.toThrow();
    vi.stubEnv('OBJECT_STORAGE_ENDPOINT', 'http://127.0.0.1:1');
    await expect(readMediaSourceBuffer(URL_OF_KEY)).rejects.toThrow();
    expect(failures).toEqual([403, 403, undefined]);
  });

  it('describes a stored file without the link and the headers of the storage', async () => {
    storage.put(KEY, 'picture');
    const described = await withMediaSourceStream(
      URL_OF_KEY,
      {},
      async ({ stream, headers, ...source }) => {
        // a stream of bytes, like the one of a file on the disk
        expect(stream.readableObjectMode).toBe(false);
        stream.resume();
        return { ...source, headers: Object.fromEntries(headers) };
      }
    );
    expect(described).toEqual({
      size: 7,
      finalUrl: KEY,
      status: 200,
      headers: { 'content-length': '7' },
      local: false,
    });
  });

  it('reads the disk and asks the storage nothing when the file is in both', async () => {
    onDisk('from disk');
    storage.put(KEY, 'picture');
    await expect(readMediaSourceBuffer(URL_OF_KEY)).resolves.toEqual(
      Buffer.from('from disk')
    );
    await expect(readStream(URL_OF_KEY)).resolves.toEqual(
      Buffer.from('from disk')
    );
    await authorizeMediaSource(URL_OF_KEY);
    expect(storage.requests).toEqual([]);
  });

  it.each([
    ['in neither place', () => undefined],
    ['deleted, that is empty in the storage', () => storage.put(KEY, '')],
  ])('has no file that is %s', async (_name, prepare) => {
    prepare();
    for (const read of [
      () => authorizeMediaSource(URL_OF_KEY),
      () => readMediaSourceBuffer(URL_OF_KEY),
      () => readStream(URL_OF_KEY),
      () => readRange(URL_OF_KEY),
      () => getMediaSourceMetadata(URL_OF_KEY),
    ]) {
      await expect(read()).rejects.toBeInstanceOf(InvalidMediaSourceError);
    }
  });

  it('finds a file that left the disk between the check and the opening', async () => {
    storage.put(KEY, 'picture');
    const stat = vi.mocked(fsPromises.stat) as any;
    const real = stat.getMockImplementation();
    stat.mockImplementation(async (path: string) => {
      const details = await real(path);
      rmSync(path);
      return details;
    });
    try {
      for (const read of [readMediaSourceBuffer, readStream]) {
        onDisk('picture');
        await expect(read(URL_OF_KEY)).resolves.toEqual(Buffer.from('picture'));
      }
      onDisk('picture');
      await expect(readRange(URL_OF_KEY)).resolves.toEqual(Buffer.from('ict'));
    } finally {
      stat.mockImplementation(real);
    }
  });

  it.each([403, 500, 503])(
    'tells an answer %i of the storage from a missing file',
    async (status) => {
      storage.put(KEY, 'picture');
      storage.fail(status);
      for (const read of [
        () => authorizeMediaSource(URL_OF_KEY),
        () => readMediaSourceBuffer(URL_OF_KEY),
        () => readStream(URL_OF_KEY),
        () => readRange(URL_OF_KEY),
        () => getMediaSourceMetadata(URL_OF_KEY),
      ]) {
        const error = await read().catch((err: unknown) => err);
        expect(error).toBeInstanceOf(ObjectStorageUnavailableError);
        expect((error as Error).message).toContain(String(status));
      }
    }
  );

  it('keeps the signed link out of the error when the storage is down', async () => {
    vi.stubEnv('OBJECT_STORAGE_ENDPOINT', 'http://127.0.0.1:1');
    const error: any = await readMediaSourceBuffer(URL_OF_KEY).catch(
      (err) => err
    );
    expect(error).toBeInstanceOf(ObjectStorageUnavailableError);
    expect(error.cause).toBeUndefined();
    expect(`${error.stack}${JSON.stringify(error)}`).not.toMatch(
      /X-Amz|test-access/
    );
  });

  it('gives up on a storage that stays silent', async () => {
    storage.state.intercept = () => true;
    await expect(
      readMediaSourceBuffer(URL_OF_KEY, { headerTimeoutMs: 50 })
    ).rejects.toBeInstanceOf(ObjectStorageUnavailableError);
  });

  it('gives up on a body that stops half way', async () => {
    storage.state.intercept = (_req, res) => {
      res.writeHead(200, { 'Content-Length': 7 });
      res.write('pic');
      return true;
    };
    await expect(
      readMediaSourceBuffer(URL_OF_KEY, { idleTimeoutMs: 50 })
    ).rejects.toBeInstanceOf(ObjectStorageUnavailableError);
    await expect(
      readStream(URL_OF_KEY, { idleTimeoutMs: 50 })
    ).rejects.toBeInstanceOf(ObjectStorageUnavailableError);
  });

  it('gives up on a body that comes too slowly', async () => {
    storage.state.intercept = (_req, res) => {
      res.writeHead(200, { 'Content-Length': 1_000 });
      const drops = setInterval(() => res.write('.'), 10);
      res.on('close', () => clearInterval(drops));
      return true;
    };
    for (const read of [readMediaSourceBuffer, readStream]) {
      await expect(
        read(URL_OF_KEY, { bodyTimeoutMs: 100 })
      ).rejects.toBeInstanceOf(ObjectStorageUnavailableError);
    }
  });

  it('gives a form the name and the length of a file of the disk', async () => {
    onDisk('from disk');
    const consume = async ({ stream }: MediaSourceStream) => {
      const form = new FormData();
      form.append('file', stream);
      const length = await new Promise<number>((done, fail) =>
        form.getLength((error, size) => (error ? fail(error) : done(size)))
      );
      const [header] = (form as any)._streams;
      return [
        /filename="([^"]+)"/.exec(header)?.[1],
        length - header.length - (form as any)._lastBoundary().length - 2,
      ];
    };
    const name = KEY.split('/').pop();
    await expect(
      withMediaSourceStream(URL_OF_KEY, {}, consume)
    ).resolves.toEqual([name, 9]);
    await expect(
      withMediaSourceRange(
        URL_OF_KEY,
        { start: 1, end: 3, totalSize: 9 },
        consume
      )
    ).resolves.toEqual([name, 3]);
  });

  it('does not take an error of the reader for an error of the storage', async () => {
    storage.put(KEY, 'picture');
    const refused = Object.assign(new Error('platform refused'), {
      code: 'ENOENT',
    });
    await expect(
      withMediaSourceStream(URL_OF_KEY, {}, async () => {
        throw refused;
      })
    ).rejects.toBe(refused);
    onDisk('from disk');
    storage.requests.length = 0;
    await expect(
      withMediaSourceStream(URL_OF_KEY, {}, async () => {
        throw refused;
      })
    ).rejects.toBe(refused);
    expect(storage.requests).toEqual([]);
  });

  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
  // an error without a listener ends the whole process
  const fatal = async (scenario: () => Promise<unknown>) => {
    const caught: unknown[] = [];
    const events = ['uncaughtException', 'unhandledRejection'] as const;
    const listeners = events.map((event) => process.listeners(event as any));
    for (const event of events) {
      process.removeAllListeners(event);
      process.on(event as any, (error: unknown) => caught.push(error));
    }
    try {
      await scenario().catch(() => undefined);
      await pause(100);
    } finally {
      events.forEach((event, index) => {
        process.removeAllListeners(event);
        for (const listener of listeners[index]) {
          process.on(event as any, listener as any);
        }
      });
    }
    return caught;
  };

  describe('a stream that nobody waits for', () => {
    // sends a half, then breaks the connection, or goes on when it must not
    const half = (then: 'breaks' | 'goes on') => {
      storage.state.intercept = (_req, res) => {
        res.writeHead(200, { 'Content-Length': 1_000_000 });
        res.write(Buffer.alloc(200_000));
        const more = setInterval(() => res.write('more'), 5);
        res.on('close', () => clearInterval(more));
        if (then === 'breaks') setTimeout(() => res.destroy(), 30);
        return true;
      };
    };

    it.each([
      [
        'left while it was read',
        'goes on',
        async (stream: Readable) => {
          stream.resume();
        },
      ],
      [
        'left with an error while it was read',
        'goes on',
        async (stream: Readable) => {
          stream.resume();
          throw new Error('the platform refused');
        },
      ],
      ['left without reading', 'breaks', async () => undefined],
      [
        'not read yet when the storage broke off',
        'breaks',
        async () => {
          await pause(80);
        },
      ],
      [
        'read without a listener when the storage broke off',
        'breaks',
        async (stream: Readable) => {
          stream.resume();
          await pause(80);
        },
      ],
    ] as const)(
      'does not end the process: %s',
      async (_name, then, consume) => {
        half(then);
        await expect(
          fatal(() =>
            withMediaSourceStream(URL_OF_KEY, {}, ({ stream }) =>
              consume(stream)
            )
          )
        ).resolves.toEqual([]);
      }
    );
  });

  it('does not end the process when the disk fails and nobody listens', async () => {
    onDisk('from disk');
    const open = vi.mocked(fsPromises.open) as any;
    const real = open.getMockImplementation();
    open.mockImplementation(async (path: string) => {
      const handle = await real(path);
      handle.read = async () => {
        throw Object.assign(new Error('i/o error'), { code: 'EIO' });
      };
      return handle;
    });
    const range = { start: 0, end: 3, totalSize: 9 };
    const failed = vi.fn();
    const reads = [
      (consume: any) => withMediaSourceStream(URL_OF_KEY, {}, consume),
      (consume: any) => withMediaSourceRange(URL_OF_KEY, range, consume),
    ];
    try {
      await expect(
        fatal(async () => {
          for (const read of reads) {
            await read(async ({ stream }: MediaSourceStream) => {
              stream.resume();
              await pause(30);
            });
            // who reads it still gets the error
            await read(drain).catch(failed);
          }
        })
      ).resolves.toEqual([]);
      expect(failed.mock.calls.map(([error]) => error.code)).toEqual([
        'EIO',
        'EIO',
      ]);
    } finally {
      open.mockImplementation(real);
    }
  });

  it('refuses a range the storage answers differently', async () => {
    storage.state.intercept = (_req, res) => {
      res
        .writeHead(206, { 'Content-Range': 'bytes 0-2/7', 'Content-Length': 3 })
        .end('pic');
      return true;
    };
    await expect(readRange(URL_OF_KEY)).rejects.toThrow(/Content-Range/);
  });

  it('does not follow a redirect of the storage', async () => {
    storage.state.intercept = (_req, res) => {
      res.writeHead(302, { Location: `${storage.endpoint}/elsewhere` }).end();
      return true;
    };
    await expect(readMediaSourceBuffer(URL_OF_KEY)).rejects.toBeInstanceOf(
      ObjectStorageUnavailableError
    );
    expect(storage.requests).toHaveLength(1);
  });

  it('keeps the size limit of 1 GiB unless the caller raises it', async () => {
    const size = 1024 ** 3 + 1;
    storage.state.intercept = (_req, res) => {
      res.writeHead(200, { 'Content-Length': size }).flushHeaders();
      if (_req.method === 'HEAD') res.end();
      return true;
    };
    await expect(getMediaSourceMetadata(URL_OF_KEY)).rejects.toThrow(
      /too large/
    );
    await expect(readStream(URL_OF_KEY)).rejects.toThrow(/too large/);
    await expect(
      getMediaSourceMetadata(URL_OF_KEY, { maxBytes: size })
    ).resolves.toMatchObject({ size });
    await expect(
      withMediaSourceStream(
        URL_OF_KEY,
        { maxBytes: size },
        async (source) => source.size
      )
    ).resolves.toBe(size);
    // the check of a post never looked at the size
    await expect(authorizeMediaSource(URL_OF_KEY)).resolves.toBeUndefined();
  });

  it('signs every range anew, also an hour after the first one', async () => {
    storage.put(KEY, 'picture');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-02T10:00:00Z'));
    await readRange(URL_OF_KEY);
    vi.setSystemTime(new Date('2027-01-02T11:01:00Z'));
    await readRange(URL_OF_KEY);
    expect(
      storage.requests.map(({ url }) => url.searchParams.get('X-Amz-Date'))
    ).toEqual(['20270102T100000Z', '20270102T110100Z']);
  });

  it.each([
    ['a path out of the uploads', `../${KEY}`],
    [
      'dots inside of the URL',
      `https://app.example.test/uploads/x/../../${KEY}`,
    ],
    [
      'encoded dots inside of the URL',
      `https://app.example.test/uploads/%2e%2e/${KEY}`,
    ],
    ['a file without a date', 'https://app.example.test/uploads/a.jpg'],
    ['a MOV', URL_OF_KEY.replace('.jpg', '.mov')],
  ])('never asks the storage for %s', async (_name, path) => {
    await expect(
      readMediaSourceBuffer(path, {
        fetchImpl: vi.fn().mockRejectedValue(new Error('remote')),
      })
    ).rejects.toThrow();
    expect(storage.requests).toEqual([]);
  });

  it.each([
    `https://cdn.example.test/uploads/${KEY}`,
    `https://app.example.test.evil.test/uploads/${KEY}`,
  ])('takes %s for a remote file as before', async (path) => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('remote'));
    await expect(readMediaSourceBuffer(path, { fetchImpl })).resolves.toEqual(
      Buffer.from('remote')
    );
    expect(fetchImpl.mock.calls[0][0]).toBe(path);
    expect(storage.requests).toEqual([]);
  });

  it('works as before without the variables', async () => {
    storage.put(KEY, 'picture');
    vi.stubEnv('OBJECT_STORAGE_ENDPOINT', '');
    vi.stubEnv('OBJECT_STORAGE_REGION', '');
    vi.stubEnv('OBJECT_STORAGE_BUCKET', '');
    vi.stubEnv('OBJECT_STORAGE_ACCESS_KEY', '');
    vi.stubEnv('OBJECT_STORAGE_SECRET_KEY', '');
    await expect(authorizeMediaSource(URL_OF_KEY)).rejects.toBeInstanceOf(
      InvalidMediaSourceError
    );
    await expect(readMediaSourceBuffer(URL_OF_KEY)).rejects.toBeInstanceOf(
      InvalidMediaSourceError
    );
    onDisk('from disk');
    await expect(readStream(URL_OF_KEY)).resolves.toEqual(
      Buffer.from('from disk')
    );
    expect(storage.requests).toEqual([]);
  });
});
