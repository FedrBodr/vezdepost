import { isAbsolute, relative, resolve, sep } from 'node:path';
import { addAbortSignal, Readable } from 'node:stream';
import {
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const SIGNED_URL_SECONDS = 60 * 60;
const CONNECT_TIMEOUT_MS = 5_000;
const WRITE_TIMEOUT_MS = 30_000;

const SETTINGS = {
  endpoint: 'OBJECT_STORAGE_ENDPOINT',
  region: 'OBJECT_STORAGE_REGION',
  bucket: 'OBJECT_STORAGE_BUCKET',
  accessKeyId: 'OBJECT_STORAGE_ACCESS_KEY',
  secretAccessKey: 'OBJECT_STORAGE_SECRET_KEY',
} as const;

export type ObjectStorageConfig = Record<keyof typeof SETTINGS, string>;

// [large/]YYYY/MM/DD/<name>.<type>, as LocalStorage names the files. The name is
// 32 random numbers from 0 to 16 in hexadecimal, so it can be longer than 32.
// The types are all that LocalStorage accepts, as file-type names them.
// A MOV is not here: it lives on the disk until it is an MP4.
const OBJECT_KEY =
  /^(?:large\/)?\d{4}\/\d{2}\/\d{2}\/[\da-f]{32,64}\.(?:jpe?g|png|gif|webp|avif|bmp|tiff?|mp4|mp[123]|m4[abp]|f4[abpv]|wav|og[ga]|spx)$/;

// The storage did not answer, or refused: nothing is known about the file
export class ObjectStorageUnavailableError extends Error {
  readonly code = 'OBJECT_STORAGE_UNAVAILABLE';

  constructor(reason?: string | number) {
    super(`The file storage is unavailable${reason ? ` (${reason})` : ''}`);
    this.name = 'ObjectStorageUnavailableError';
  }
}

// Also inside of the error of an HTTP client that was sending the file
export function isObjectStorageUnavailable(error: any): boolean {
  for (let depth = 0; error && depth < 5; depth++, error = error.cause) {
    if (error.code === 'OBJECT_STORAGE_UNAVAILABLE') return true;
  }
  return false;
}

const reported = new Set<string>();
const disabled = (reason: string): undefined => {
  if (!reported.has(reason)) {
    reported.add(reason);
    console.error(`Object storage is off: ${reason}`);
  }
  return undefined;
};

// A second place for the uploads next to the disk. Undefined when it is not set
// up: then the disk is the only one, as if this file did not exist.
export function objectStorageConfig(): ObjectStorageConfig | undefined {
  if ((process.env.STORAGE_PROVIDER || 'local') !== 'local') return undefined;

  const entries = Object.entries(SETTINGS);
  const missing = entries.filter(([, variable]) => !process.env[variable]);
  if (missing.length === entries.length) return undefined;
  if (missing.length) {
    return disabled(
      `${missing.map(([, variable]) => variable).join(', ')} not set`
    );
  }
  if (!/^https?:\/\/[^/]/i.test(process.env.OBJECT_STORAGE_ENDPOINT!)) {
    return disabled('OBJECT_STORAGE_ENDPOINT is not an address');
  }
  return Object.fromEntries(
    entries.map(([name, variable]) => [name, process.env[variable]!])
  ) as ObjectStorageConfig;
}

export const isObjectKey = (key: string) => OBJECT_KEY.test(key);

// The key of a file is its path inside of the uploads, the same as in its link
export function objectStorageKey(file: string): string | undefined {
  if (!process.env.UPLOAD_DIRECTORY) return undefined;
  const path = relative(resolve(process.env.UPLOAD_DIRECTORY), file);
  if (isAbsolute(path)) return undefined;
  const key = path.split(sep).join('/');
  return isObjectKey(key) ? key : undefined;
}

let opened: { settings: string; client: S3Client } | undefined;

function objectStorage() {
  const config = objectStorageConfig();
  if (!config) throw new ObjectStorageUnavailableError('not set up');

  const settings = JSON.stringify(config);
  if (opened?.settings !== settings) {
    opened = {
      settings,
      client: new S3Client({
        endpoint: config.endpoint,
        region: config.region,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
        forcePathStyle: true,
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
        requestHandler: { connectionTimeout: CONNECT_TIMEOUT_MS },
      }),
    };
  }
  return { client: opened.client, bucket: config.bucket };
}

// Signed for one method only and never to be logged: it opens the file
export async function signObjectUrl(
  method: 'GET' | 'HEAD',
  key: string
): Promise<string> {
  const { client, bucket } = objectStorage();
  const object = { Bucket: bucket, Key: key };
  return getSignedUrl(
    client,
    method === 'HEAD'
      ? new HeadObjectCommand(object)
      : new GetObjectCommand(object),
    { expiresIn: SIGNED_URL_SECONDS }
  );
}

// How a file is deleted: an empty object means "deleted" to every reader
export async function replaceObjectWithEmpty(key: string): Promise<void> {
  const { client, bucket } = objectStorage();
  try {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: '',
        ContentLength: 0,
      }),
      { abortSignal: AbortSignal.timeout(WRITE_TIMEOUT_MS) }
    );
  } catch (error: any) {
    throw toStorageError(error);
  }
}

// The original error carries the signed request
const toStorageError = (error: any) =>
  new ObjectStorageUnavailableError(
    error?.$metadata?.httpStatusCode || error?.name
  );

const withinTime = (ms: number, signal?: AbortSignal) =>
  AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);

export type ListedObject = { key: string; size: number; storedAt: number };

// The objects whose keys begin with the prefix, in the order of the keys, up to a
// thousand at a time
export async function* listObjects(
  prefix: string,
  signal?: AbortSignal,
  startAfter?: string
): AsyncGenerator<ListedObject[]> {
  const { client, bucket } = objectStorage();
  let ContinuationToken: string | undefined;
  do {
    const page = await client
      .send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          StartAfter: startAfter,
          ContinuationToken,
        }),
        { abortSignal: withinTime(WRITE_TIMEOUT_MS, signal) }
      )
      .catch((error) => {
        throw toStorageError(error);
      });
    yield (page.Contents || []).map(({ Key, Size, LastModified }) => ({
      key: Key!,
      size: Size ?? 0,
      storedAt: LastModified?.getTime() ?? Infinity,
    }));
    ContinuationToken = page.IsTruncated
      ? page.NextContinuationToken
      : undefined;
  } while (ContinuationToken);
}

export async function describeObject(
  key: string
): Promise<(ListedObject & { metadata: Record<string, string> }) | undefined> {
  const { client, bucket } = objectStorage();
  try {
    const found = await client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key }),
      { abortSignal: withinTime(WRITE_TIMEOUT_MS) }
    );
    return {
      key,
      size: found.ContentLength ?? 0,
      storedAt: found.LastModified?.getTime() ?? 0,
      metadata: found.Metadata ?? {},
    };
  } catch (error: any) {
    if (error?.$metadata?.httpStatusCode === 404) return undefined;
    throw toStorageError(error);
  }
}

// The whole object, read without the disk and without a signed link. Breaks off
// with an error when the storage does, never ends early. Tells when the object
// that is being read was put there.
export async function* readObject(
  key: string,
  timeoutMs: number,
  signal?: AbortSignal,
  onStoredAt?: (at: number) => void
): AsyncGenerator<Buffer> {
  const { client, bucket } = objectStorage();
  let body: Readable | undefined;
  try {
    const abortSignal = withinTime(timeoutMs, signal);
    const found = await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key }),
      { abortSignal }
    );
    onStoredAt?.(found.LastModified?.getTime() ?? Infinity);
    body = found.Body as Readable;
    // stays also after the reading: an error without a listener ends the process
    body.on('error', () => undefined);
    addAbortSignal(abortSignal, body);
    let size = 0;
    for await (const chunk of body) {
      size += chunk.length;
      yield chunk as Buffer;
    }
    if (size !== found.ContentLength) throw new Error('Incomplete');
  } catch (error) {
    throw toStorageError(error);
  } finally {
    body?.destroy();
  }
}

// Never replaces anything: resolves to false when the key is taken, also by an
// empty object, or is being written right now.
export async function storeNewObject(
  key: string,
  body: Readable,
  file: { size: number; md5: string; sha256: string; mtime: number },
  timeoutMs: number,
  signal?: AbortSignal
): Promise<boolean> {
  const { client, bucket } = objectStorage();
  // The SDK does not listen to the body. Without a listener its error ends the
  // process, and the request waits for the rest of the file; the listener stays,
  // since a stream can also fail after all is over.
  const broken = new AbortController();
  body.on('error', () => broken.abort());
  try {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentLength: file.size,
        ContentMD5: file.md5,
        IfNoneMatch: '*',
        Metadata: { sha256: file.sha256, mtime: String(file.mtime) },
      }),
      {
        abortSignal: AbortSignal.any([
          withinTime(timeoutMs, signal),
          broken.signal,
        ]),
      }
    );
    return true;
  } catch (error: any) {
    if ([409, 412].includes(error?.$metadata?.httpStatusCode)) return false;
    throw toStorageError(error);
  } finally {
    body.destroy();
  }
}
