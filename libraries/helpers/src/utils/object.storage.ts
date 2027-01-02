import { isAbsolute, relative, resolve, sep } from 'node:path';
import {
  GetObjectCommand,
  HeadObjectCommand,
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
  /^(?:large\/)?20\d{2}\/\d{2}\/\d{2}\/[\da-f]{32,64}\.(?:jpe?g|png|gif|webp|avif|bmp|tiff?|mp4|mp[123]|m4[abp]|f4[abpv]|wav|og[ga]|spx)$/;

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

// The time of the file, in seconds, is kept in the metadata of its object: the
// object itself is as old as its copy
export const OBJECT_MTIME = 'mtime';

// Everything that is downloaded is paid for, so whoever counts it listens here
let onRead: ((bytes: number) => void) | undefined;
export const onObjectRead = (listener: (bytes: number) => void) => {
  onRead = listener;
};
export const reportObjectRead = (bytes: number) => onRead?.(bytes);
// So is every request, also for a file that is not there
let onRequest: (() => void) | undefined;
export const onObjectRequest = (listener: () => void) => {
  onRequest = listener;
};
export const reportObjectRequest = () => onRequest?.();

// And so is whoever warns that the storage fails. 401 and 403: not our key
let onFailure: ((status?: number) => void) | undefined;
export const onObjectFailure = (listener: (status?: number) => void) => {
  onFailure = listener;
};
export const reportObjectFailure = (status?: number) => onFailure?.(status);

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
    reportObjectFailure(error?.$metadata?.httpStatusCode);
    // the original error carries the signed request
    throw new ObjectStorageUnavailableError(
      error?.$metadata?.httpStatusCode || error?.name
    );
  }
}
