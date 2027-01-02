import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CreateBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  InvalidMediaSourceError,
  authorizeMediaSource,
  getMediaSourceMetadata,
  readMediaSourceBuffer,
  withMediaSourceRange,
} from './media.source';
import {
  ObjectStorageUnavailableError,
  replaceObjectWithEmpty,
} from './object.storage';

// A real S3 checks the signatures, the small server of the other specs does not:
// docker run --rm -p 9000:9000 -e MINIO_ROOT_USER=minio-user \
//   -e MINIO_ROOT_PASSWORD=minio-password <minio image> server /data
// OBJECT_STORAGE_TEST_ENDPOINT=http://127.0.0.1:9000 pnpm exec vitest run minio
const endpoint = process.env.OBJECT_STORAGE_TEST_ENDPOINT;
const KEY = `2027/01/02/${'0f'.repeat(16)}.jpg`;
const body = Buffer.from('picture of a real storage');

describe.skipIf(!endpoint)('object storage against a real S3', () => {
  const bucket = `uploads-${Date.now()}`;
  let uploads: string;

  beforeAll(async () => {
    const client = new S3Client({
      endpoint,
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId: 'minio-user',
        secretAccessKey: 'minio-password',
      },
    });
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
    await client.send(
      new PutObjectCommand({ Bucket: bucket, Key: KEY, Body: body })
    );
    uploads = mkdtempSync(join(tmpdir(), 'postiz-minio-'));
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('DISABLE_SSRF_PROTECTION', 'true');
    vi.stubEnv('OBJECT_STORAGE_ENDPOINT', endpoint!);
    vi.stubEnv('OBJECT_STORAGE_REGION', 'us-east-1');
    vi.stubEnv('OBJECT_STORAGE_BUCKET', bucket);
    vi.stubEnv('OBJECT_STORAGE_ACCESS_KEY', 'minio-user');
    vi.stubEnv('OBJECT_STORAGE_SECRET_KEY', 'minio-password');
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(uploads, { recursive: true, force: true });
  });

  it('reads the whole file, a part of it and its size', async () => {
    await authorizeMediaSource(KEY);
    await expect(readMediaSourceBuffer(KEY)).resolves.toEqual(body);
    await expect(getMediaSourceMetadata(KEY)).resolves.toMatchObject({
      size: body.length,
    });
    const part = await withMediaSourceRange(
      KEY,
      { start: 3, end: 8, totalSize: body.length },
      async ({ stream }) => {
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(Buffer.from(chunk));
        return Buffer.concat(chunks);
      }
    );
    expect(part).toEqual(body.subarray(3, 9));
  });

  it('tells a missing file from a refused key', async () => {
    const missing = KEY.replace('.jpg', '.png');
    await expect(readMediaSourceBuffer(missing)).rejects.toBeInstanceOf(
      InvalidMediaSourceError
    );
    vi.stubEnv('OBJECT_STORAGE_SECRET_KEY', 'wrong');
    await expect(readMediaSourceBuffer(KEY)).rejects.toBeInstanceOf(
      ObjectStorageUnavailableError
    );
    vi.stubEnv('OBJECT_STORAGE_SECRET_KEY', 'minio-password');
  });

  it('has no file once it is replaced with an empty one', async () => {
    await replaceObjectWithEmpty(KEY);
    for (const read of [authorizeMediaSource, readMediaSourceBuffer]) {
      await expect(read(KEY)).rejects.toBeInstanceOf(InvalidMediaSourceError);
    }
  });
});
