import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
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
import { startObjectStorage } from '@gitroom/helpers/utils/object.storage.test.server';
import { ObjectStorageDelivery } from '@gitroom/nestjs-libraries/upload/object.storage.delivery';
import compression from 'compression';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import {
  UploadsController,
  compressible,
} from '@gitroom/backend/api/routes/uploads.controller';

// Runs the real nginx with var/docker/nginx.conf. The prod image has the nginx
// of Debian 12, which is 1.22:
// NGINX_TEST_IMAGE=nginx:1.22 pnpm exec vitest run nginx.uploads
const image = process.env.NGINX_TEST_IMAGE;
const MODIFIED = 'Sat, 02 Jan 2027 08:00:00 GMT';
const mtime = Date.parse(MODIFIED) / 1000;
const content = '0123456789';
const key = (name: string, extension = 'jpg') =>
  `2027/01/02/${name.repeat(32)}.${extension}`;
const ON_DISK = key('a');
const STORED = key('b');

// How /uploads/ was served while the disk was the only place. A file on the
// disk, and everything without the storage, has to look the same.
const REFERENCE = `
    server {
        listen 5001;
        gzip on;
        gzip_types text/plain text/css application/json application/javascript text/xml application/xml application/xml+rss text/javascript;
        location /uploads/ {
            alias /uploads/;
            add_header X-Content-Type-Options "nosniff" always;
            add_header Content-Security-Policy "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'none'; script-src 'none'; frame-ancestors 'none'; sandbox" always;
            types {
                image/jpeg jpg jpeg;
                image/png png;
                image/gif gif;
                image/webp webp;
                image/avif avif;
                image/bmp bmp;
                image/tiff tif tiff;
                video/mp4 mp4;
            }
            default_type application/octet-stream;
        }
    }
}`;

describe.skipIf(!image)('nginx in front of the uploads', () => {
  let directory: string;
  let container: string;
  let app: INestApplication;
  let storage: Awaited<ReturnType<typeof startObjectStorage>>;
  let served: ReturnType<typeof vi.spyOn>;
  let ports: { current: string; reference: string };

  // not fetch: it would hide a Connection header and decode the body
  const ask = (
    server: 'current' | 'reference',
    path: string,
    headers: Record<string, string> = {},
    method = 'GET'
  ) =>
    new Promise<{ status: number; headers: any; body: string }>(
      (done, fail) => {
        const call = request(
          {
            port: ports[server],
            path: `/uploads/${path}`,
            headers,
            method,
            agent: false,
          },
          async (response) => {
            const chunks: Buffer[] = [];
            for await (const chunk of response) chunks.push(chunk as Buffer);
            const { date, ...rest } = response.headers;
            done({
              status: response.statusCode!,
              headers: rest,
              body: Buffer.concat(chunks).toString(),
            });
          }
        );
        call.on('error', fail);
        call.end();
      }
    );
  const docker = (...args: string[]) =>
    execFileSync('docker', args, { encoding: 'utf8' }).trim();

  beforeAll(async () => {
    storage = await startObjectStorage();
    Reflect.defineMetadata(
      'design:paramtypes',
      [ObjectStorageDelivery],
      UploadsController
    );
    const delivery = new ObjectStorageDelivery();
    served = vi.spyOn(delivery, 'serve');
    const module = await Test.createTestingModule({
      controllers: [UploadsController],
      providers: [{ provide: ObjectStorageDelivery, useValue: delivery }],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use(compression({ filter: compressible }));
    await app.listen(0, '0.0.0.0');
    const { port } = app.getHttpServer().address() as AddressInfo;

    directory = mkdtempSync(join(tmpdir(), 'postiz-nginx-'));
    const file = join(directory, 'uploads', ON_DISK);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    utimesSync(file, mtime, mtime);
    writeFileSync(
      join(directory, 'nginx.conf'),
      readFileSync(join(__dirname, 'nginx.conf'), 'utf8')
        .replaceAll('localhost:3000', `host.docker.internal:${port}`)
        .trimEnd()
        .replace(/\}$/, REFERENCE)
    );
    container = docker(
      ...['run', '-d', '--rm', '-p', '127.0.0.1::5000'],
      ...['-p', '127.0.0.1::5001'],
      ...['--add-host', 'host.docker.internal:host-gateway'],
      ...['-v', `${join(directory, 'nginx.conf')}:/etc/nginx/nginx.conf:ro`],
      ...['-v', `${join(directory, 'uploads')}:/uploads:ro`, image!],
      ...['sh', '-c', "useradd -r www && exec nginx -g 'daemon off;'"]
    );
    const published = (inside: number) =>
      docker('port', container, String(inside)).split(':').pop()!;
    ports = { current: published(5000), reference: published(5001) };
    await vi.waitFor(() => ask('current', ON_DISK), {
      timeout: 20_000,
      interval: 200,
    });
  }, 120_000);

  afterAll(async () => {
    if (container) docker('rm', '-f', container);
    await app?.close();
    await storage?.stop();
    rmSync(directory, { recursive: true, force: true });
  });

  beforeEach(() => {
    storage.configure();
    storage.objects.clear();
    storage.state.intercept = undefined;
    storage.put(STORED, content, {
      ETag: '"stored"',
      'x-amz-meta-mtime': String(mtime),
    });
    served.mockClear();
    // the Redis of the specs is a map in memory
    (ioRedis as any).data.clear();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  const without = () => {
    for (const name of [
      'ENDPOINT',
      'REGION',
      'BUCKET',
      'ACCESS_KEY',
      'SECRET_KEY',
    ]) {
      vi.stubEnv(`OBJECT_STORAGE_${name}`, '');
    }
  };

  const requests: Array<[string, Record<string, string>, string?]> = [
    ['GET', {}],
    ['HEAD', {}, 'HEAD'],
    ['bytes=0-0', { Range: 'bytes=0-0' }],
    ['bytes= 2 - 3', { Range: 'bytes= 2 - 3' }],
    ['bytes=5-', { Range: 'bytes=5-' }],
    ['bytes=-5', { Range: 'bytes=-5' }],
    ['a range after the end', { Range: 'bytes=10-' }],
    ['a broken range', { Range: 'bytes=x' }],
    ['If-Modified-Since', { 'If-Modified-Since': MODIFIED }],
    [
      'another If-Modified-Since',
      { 'If-Modified-Since': 'Sun, 03 Jan 2027 08:00:00 GMT' },
    ],
    ['another If-None-Match', { 'If-None-Match': '"other"' }],
    ['If-Range with a date', { Range: 'bytes=0-1', 'If-Range': MODIFIED }],
    ['Accept-Encoding', { 'Accept-Encoding': 'gzip, br' }],
    ['If-Range with a tag', { Range: 'bytes=0-1', 'If-Range': '"other"' }],
  ];

  it.each(requests)(
    'sends a file of the disk as before, without the backend: %s',
    async (_name, headers, method) => {
      expect(await ask('current', ON_DISK, headers, method)).toEqual(
        await ask('reference', ON_DISK, headers, method)
      );
      expect(served).not.toHaveBeenCalled();
    }
  );

  it.each(requests)(
    'sends a file of the storage like one of the disk: %s',
    async (_name, headers, method) => {
      const disk = await ask('reference', ON_DISK, headers, method);
      const stored = await ask('current', STORED, headers, method);
      expect(served).toHaveBeenCalledOnce();
      expect(stored.status).toBe(disk.status);
      if (disk.status === 416) {
        expect(stored.headers['content-range']).toBe(
          disk.headers['content-range']
        );
        return;
      }
      expect(stored.body).toBe(disk.body);
      // the only two differences
      expect(stored.headers).toEqual({
        ...disk.headers,
        etag: '"stored"',
        'cache-control': 'public, max-age=3600',
      });
    }
  );

  it.each(['mp3', 'bmp'])(
    'sends a .%s of the storage like one of the disk, not compressed',
    async (extension) => {
      const sound = 'sound '.repeat(1_000);
      const disk = key('d', extension);
      const stored = key('e', extension);
      writeFileSync(join(directory, 'uploads', disk), sound);
      utimesSync(join(directory, 'uploads', disk), mtime, mtime);
      storage.put(stored, sound, {
        ETag: '"stored"',
        'x-amz-meta-mtime': String(mtime),
      });
      for (const range of [undefined, 'bytes=1000-3999']) {
        const headers = {
          'Accept-Encoding': 'gzip, br',
          ...(range ? { Range: range } : {}),
        };
        const expected = await ask('reference', disk, headers);
        expect(await ask('current', stored, headers)).toEqual({
          ...expected,
          headers: {
            ...expected.headers,
            etag: '"stored"',
            'cache-control': 'public, max-age=3600',
          },
        });
      }
    }
  );

  it('recognizes the tag of a file of the storage', async () => {
    const response = await ask('current', STORED, {
      'If-None-Match': '"stored"',
    });
    expect(response.status).toBe(304);
    expect(response.body).toBe('');
  });

  it.each([
    ['a missing file', key('c')],
    ['another name', 'nothing/here.jpg'],
    ['a directory', '2027/01/'],
    ['the directory of the uploads', ''],
    ['a file of the storage', STORED],
  ])('answers as before without the variables: %s', async (_name, path) => {
    without();
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
      expect(await ask('current', path, {}, method)).toEqual(
        await ask('reference', path, {}, method)
      );
    }
    expect(storage.requests.filter((r) => r.key === key('c'))).toEqual([]);
  });

  it('answers 404 as before for a deleted file', async () => {
    storage.put(STORED, '');
    expect(await ask('current', STORED)).toEqual(
      await ask('reference', key('c'))
    );
  });

  it('does not bother the backend with other methods', async () => {
    expect((await ask('current', STORED, {}, 'POST')).status).toBe(404);
    expect((await ask('current', STORED, {}, 'PUT')).status).toBe(405);
    expect(served).not.toHaveBeenCalled();
  });

  it('passes a failure of the storage on as 503, not as 404', async () => {
    storage.fail(500);
    const response = await ask('current', STORED);
    expect(response.status).toBe(503);
    expect(response.headers['retry-after']).toBe('30');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });

  it('tells the backend the address of the client', async () => {
    await ask('current', STORED, { 'X-Forwarded-For': '203.0.113.7' });
    const [req] = served.mock.calls[0] as any;
    expect(req.headers['x-forwarded-for']).toMatch(/^203\.0\.113\.7, /);
  });
});
