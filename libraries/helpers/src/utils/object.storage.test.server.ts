import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { vi } from 'vitest';

export type StoredObject = { body: Buffer; headers?: Record<string, string> };

// A tiny S3 for the specs: keeps the objects in memory, answers GET, HEAD and
// PUT by path and remembers what it was asked for.
export async function startObjectStorage() {
  const objects = new Map<string, StoredObject>();
  const requests: Array<{
    method: string;
    key: string;
    url: URL;
    headers: IncomingMessage['headers'];
  }> = [];
  const state: {
    // answers instead of the storage when it returns true
    intercept?: (req: IncomingMessage, res: ServerResponse) => boolean;
  } = {};

  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://storage.test');
    const key = decodeURIComponent(url.pathname).replace(
      /^\/uploads-bucket\//,
      ''
    );
    requests.push({ method: req.method!, key, url, headers: req.headers });
    if (state.intercept?.(req, res)) return;

    if (req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      objects.set(key, { body: Buffer.concat(chunks) });
      return res.writeHead(200, { ETag: '"stored"' }).end();
    }

    const object = objects.get(key);
    if (!object) {
      return res
        .writeHead(404, { 'Content-Type': 'application/xml' })
        .end(req.method === 'HEAD' ? undefined : '<Code>NoSuchKey</Code>');
    }
    const { body } = object;
    const headers = {
      'Content-Type': 'binary/octet-stream',
      ETag: '"object"',
      'Last-Modified': 'Fri, 01 Jan 2027 10:00:00 GMT',
      'Accept-Ranges': 'bytes',
      'x-amz-request-id': 'request-1',
      'x-amz-version-id': 'version-1',
      Server: 'storage',
      ...object.headers,
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!range) {
      res.writeHead(200, { ...headers, 'Content-Length': body.length });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
    const start = range[1]
      ? Number(range[1])
      : Math.max(0, body.length - Number(range[2]));
    const end = Math.min(
      range[1] && range[2] ? Number(range[2]) : body.length - 1,
      body.length - 1
    );
    if (start >= body.length || start > end) {
      return res
        .writeHead(416, { 'Content-Range': `bytes */${body.length}` })
        .end();
    }
    res.writeHead(206, {
      ...headers,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${body.length}`,
    });
    res.end(req.method === 'HEAD' ? undefined : body.subarray(start, end + 1));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    objects,
    requests,
    state,
    endpoint,
    put: (
      key: string,
      body: Buffer | string,
      headers?: Record<string, string>
    ) => objects.set(key, { body: Buffer.from(body), headers }),
    fail: (status: number) => {
      state.intercept = (_req, res) => {
        res.writeHead(status).end();
        return true;
      };
    },
    configure: () => {
      vi.stubEnv('STORAGE_PROVIDER', 'local');
      vi.stubEnv('OBJECT_STORAGE_ENDPOINT', endpoint);
      vi.stubEnv('OBJECT_STORAGE_REGION', 'test-region');
      vi.stubEnv('OBJECT_STORAGE_BUCKET', 'uploads-bucket');
      vi.stubEnv('OBJECT_STORAGE_ACCESS_KEY', 'test-access');
      vi.stubEnv('OBJECT_STORAGE_SECRET_KEY', 'test-secret');
      // the server of the specs listens on the loopback
      vi.stubEnv('DISABLE_SSRF_PROTECTION', 'true');
    },
    stop: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
