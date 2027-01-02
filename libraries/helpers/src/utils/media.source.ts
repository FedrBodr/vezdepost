import {
  lstat,
  open,
  readFile,
  realpath,
  stat,
  unlink,
} from 'node:fs/promises';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { Readable } from 'node:stream';
import {
  SAFE_REMOTE_DNS_TIMEOUT_MS,
  SAFE_REMOTE_FETCH_MAX_BYTES,
  SafeDnsLookup,
  SafeRemoteFetchOptions,
  SafeRemoteStream,
  assertSafeRemoteUrl,
  fetchRemoteBuffer,
  fetchRemoteMetadata,
  withSafeRemoteRange,
  withSafeRemoteStream,
} from './ssrf.safe.fetch';
import {
  resolveAppOwnedLocalUploadFilePath,
  resolveLocalUploadFilePath,
} from './local.upload.path';
import {
  OBJECT_MTIME,
  ObjectStorageUnavailableError,
  objectStorageConfig,
  objectStorageKey,
  reportObjectFailure,
  reportObjectRead,
  reportObjectRequest,
  signObjectUrl,
} from './object.storage';

// The own storage is trusted to be slow: a platform that takes a big file
// slowly could finish it from the disk, so it has to be able to do it from here
const OBJECT_HEADER_TIMEOUT_MS = 10_000;
const OBJECT_BODY_TIMEOUT_MS = 30 * 60 * 1_000;

export type MediaSourceOptions = SafeRemoteFetchOptions & {
  maxBytes?: number;
};

export type MediaSourceStream = SafeRemoteStream & { local: boolean };

export class InvalidMediaSourceError extends Error {
  readonly code = 'INVALID_MEDIA_SOURCE';

  constructor() {
    super('Invalid media source');
    this.name = 'InvalidMediaSourceError';
  }
}

class MissingLocalFileError extends InvalidMediaSourceError {}

function isMissingLocalPathError(error: unknown): boolean {
  const code =
    error && typeof error === 'object'
      ? (error as { code?: unknown }).code
      : undefined;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function resolveMediaSource(
  path: string
): { kind: 'local'; path: string } | { kind: 'remote'; url: string } {
  if (/^https?:\/\//i.test(path)) {
    const local = resolveAppOwnedLocalUploadFilePath(path);
    return local
      ? { kind: 'local', path: local }
      : { kind: 'remote', url: path };
  }
  const local = resolveLocalUploadFilePath(path);
  if (!local) throw new InvalidMediaSourceError();
  return { kind: 'local', path: local };
}

async function confinedLocalPath(path: string): Promise<string> {
  const uploadDirectory = process.env.UPLOAD_DIRECTORY;
  if (!uploadDirectory) throw new InvalidMediaSourceError();

  const root = await realpath(resolve(uploadDirectory));
  let file: string;
  try {
    file = await realpath(path);
  } catch (error) {
    if (isMissingLocalPathError(error)) throw new MissingLocalFileError();
    throw error;
  }
  const relation = relative(root, file);
  if (
    relation === '..' ||
    relation.startsWith(`..${sep}`) ||
    isAbsolute(relation)
  ) {
    throw new InvalidMediaSourceError();
  }
  return file;
}

// Opened here, so that a file that is gone is known before anyone reads it. The
// path makes it the same as createReadStream(path): form-data takes the name and
// the length from it.
async function openLocalStream(
  localPath: string,
  range: { start?: number; end?: number } = {}
) {
  const stream = (await open(localPath)).createReadStream(range);
  // whoever reads it gets the error; if nobody does any more, it must not end the
  // process
  stream.on('error', () => undefined);
  return Object.assign(stream, { path: localPath });
}

async function confinedLocalFile(path: string) {
  const localPath = await confinedLocalPath(path);
  const details = await stat(localPath);
  if (!details.isFile()) throw new InvalidMediaSourceError();
  return { localPath, details };
}

type LocalFile = Awaited<ReturnType<typeof confinedLocalFile>>;

// The disk first. A file that is not on it, or has left it by the time it is
// opened, is looked for in the object storage, if there is one.
async function findUpload<T>(
  path: string,
  onDisk: (file: LocalFile) => Promise<T>
): Promise<{ file?: T; key?: string }> {
  try {
    return { file: await onDisk(await confinedLocalFile(path)) };
  } catch (error) {
    const key =
      (error instanceof MissingLocalFileError ||
        isMissingLocalPathError(error)) &&
      objectStorageConfig()
        ? objectStorageKey(path)
        : undefined;
    if (!key) throw error;
    return { key };
  }
}

// What the object storage said about the file. Never the original error: it can
// carry the signed link.
function toObjectError(error: any): Error {
  // 416: a range of an empty object, and an empty object is a deleted file
  if (error?.status === 404 || error?.status === 416) {
    return new InvalidMediaSourceError();
  }
  if (
    error instanceof InvalidMediaSourceError ||
    /too large|Invalid remote media/.test(String(error?.message))
  ) {
    return error;
  }
  // it was reported when it was made
  if (error instanceof ObjectStorageUnavailableError) return error;
  reportObjectFailure(error?.status);
  return new ObjectStorageUnavailableError(
    error?.status || error?.cause?.code || error?.name
  );
}

// A link lives for an hour and a big file is read for longer, so every request
// gets its own
async function readObject<T>(
  method: 'GET' | 'HEAD',
  key: string,
  options: MediaSourceOptions,
  read: (url: string, options: MediaSourceOptions) => Promise<T>
): Promise<T> {
  const url = await signObjectUrl(method, key);
  reportObjectRequest();
  return read(url, {
    bodyTimeoutMs: OBJECT_BODY_TIMEOUT_MS,
    headerTimeoutMs: OBJECT_HEADER_TIMEOUT_MS,
    ...options,
    maxRedirects: 0,
    onBytes(bytes) {
      reportObjectRead(bytes);
      options.onBytes?.(bytes);
    },
  });
}

async function objectMetadata(key: string, options: MediaSourceOptions) {
  try {
    const { size } = await readObject(
      'HEAD',
      key,
      options,
      fetchRemoteMetadata
    );
    if (size === 0) throw new InvalidMediaSourceError();
    return { size, finalUrl: key, local: false };
  } catch (error) {
    throw toObjectError(error);
  }
}

export type StoredObject = { size: number; etag?: string; modified?: Date };

// What is needed to answer a request for the file before any of it is read
export async function getObjectDetails(
  key: string,
  options: MediaSourceOptions = {}
): Promise<StoredObject> {
  try {
    return await readObject('HEAD', key, options, (url, limits) =>
      withSafeRemoteStream(
        url,
        { ...limits, method: 'HEAD', maxBytes: Number.MAX_SAFE_INTEGER },
        async ({ size, headers }) => {
          if (!size) throw new InvalidMediaSourceError();
          const mtime = Number(headers.get(`x-amz-meta-${OBJECT_MTIME}`));
          const modified = mtime
            ? new Date(Math.floor(mtime) * 1_000)
            : new Date(headers.get('last-modified') || NaN);
          return {
            size,
            etag: headers.get('etag') || undefined,
            modified: isNaN(+modified) ? undefined : modified,
          };
        }
      )
    );
  } catch (error) {
    throw toObjectError(error);
  }
}

export const withObjectRange = <T>(
  key: string,
  options: MediaSourceOptions & {
    start: number;
    end: number;
    totalSize: number;
  },
  consume: (source: MediaSourceStream) => Promise<T>
): Promise<T> =>
  withObjectStream(
    key,
    options,
    (url, limits, read) =>
      withSafeRemoteRange(url, { ...options, ...limits }, read),
    consume
  );

async function withObjectStream<T>(
  key: string,
  options: MediaSourceOptions,
  read: (
    url: string,
    options: MediaSourceOptions,
    consume: (source: SafeRemoteStream) => Promise<T>
  ) => Promise<T>,
  consume: (source: MediaSourceStream) => Promise<T>
): Promise<T> {
  let consuming = false;
  let left = false;
  let broken: Error | undefined;
  // whatever the reader makes of a broken download, it is known here
  const watched = async function* (stream: Readable) {
    try {
      yield* stream;
    } catch (error) {
      // closed by us, because the reader needs no more of it
      if (left) return;
      broken = toObjectError(error);
      throw broken;
    }
  };
  try {
    return await readObject('GET', key, options, (url, limits) =>
      read(url, limits, async ({ stream, size, status, headers }) => {
        if (size === 0) throw new InvalidMediaSourceError();
        consuming = true;
        // the same as from the disk, nothing else of the storage is passed on
        const described = new Headers();
        for (const name of ['content-length', 'content-range']) {
          const value = headers.get(name);
          if (value) described.set(name, value);
        }
        const body = Readable.from(watched(stream), { objectMode: false });
        // A reader can be gone by the time the download breaks, when the
        // platform answers early. Without a listener that ends the process.
        body.on('error', () => undefined);
        try {
          return await consume({
            stream: body,
            size,
            finalUrl: key,
            status,
            headers: described,
            local: false,
          });
        } finally {
          left = true;
          body.destroy();
        }
      })
    );
  } catch (error) {
    if (broken) throw broken;
    // the deadline of the whole download ends the reader from outside
    const expired = /^Remote media body/.test(String((error as any)?.message));
    throw consuming && !expired ? error : toObjectError(error);
  }
}

const resolveUploadFile = (path: string) =>
  /^[a-z][a-z\d+.-]*:/i.test(path)
    ? resolveAppOwnedLocalUploadFilePath(path)
    : resolveLocalUploadFilePath(path);

// The key of an upload in the object storage, given its public URL or its path.
// Undefined without the storage and for a file that never goes there.
export function uploadObjectKey(path: string): string | undefined {
  const file = objectStorageConfig() && resolveUploadFile(path);
  return file ? objectStorageKey(file) : undefined;
}

// The only way to delete a file of the local storage: takes its public URL or
// its path and touches nothing but a regular file inside of UPLOAD_DIRECTORY.
// Resolves to false when the path is refused, and to true when the file is gone,
// also when it was not there to begin with.
export async function removeLocalUploadFile(path: string): Promise<boolean> {
  const file = resolveUploadFile(path);
  try {
    if (!file) throw new InvalidMediaSourceError();
    // without the directory (a disk that is not mounted) nothing is known
    const root = await realpath(resolve(process.env.UPLOAD_DIRECTORY!)).catch(
      (error) => {
        if (isMissingLocalPathError(error)) throw new InvalidMediaSourceError();
        throw error;
      }
    );
    // the links are followed up to the file, but not the file itself
    const directory = await realpath(dirname(file));
    const target = join(directory, basename(file));
    if (
      (directory !== root && !directory.startsWith(root + sep)) ||
      !(await lstat(target)).isFile()
    ) {
      throw new InvalidMediaSourceError();
    }
    await unlink(target);
  } catch (error) {
    if (error instanceof InvalidMediaSourceError) {
      // the path can tell whose file it is, so it stays out of the log
      console.warn('A file was not removed: it is not a file of the uploads');
      return false;
    }
    if (!isMissingLocalPathError(error)) throw error;
  }
  return true;
}

export async function authorizeMediaSource(
  path: string,
  options: { lookup?: SafeDnsLookup; dnsTimeoutMs?: number } = {}
): Promise<void> {
  const source = resolveMediaSource(path);
  if (source.kind === 'local') {
    const { key } = await findUpload(source.path, async () => true);
    if (key) await objectMetadata(key, { maxBytes: Number.MAX_SAFE_INTEGER });
    return;
  }
  await assertSafeRemoteUrl(
    source.url,
    options.lookup,
    options.dnsTimeoutMs ?? SAFE_REMOTE_DNS_TIMEOUT_MS
  );
}

export async function readMediaSourceBuffer(
  path: string,
  options: MediaSourceOptions = {}
): Promise<Buffer> {
  const source = resolveMediaSource(path);
  if (source.kind === 'remote') return fetchRemoteBuffer(source.url, options);
  const maximum = options.maxBytes ?? SAFE_REMOTE_FETCH_MAX_BYTES;
  const found = await findUpload(source.path, ({ localPath, details }) => {
    if (details.size > maximum) throw new Error('Media source is too large');
    return readFile(localPath);
  });
  if (!found.key) return found.file;
  try {
    const body = await readObject('GET', found.key, options, fetchRemoteBuffer);
    if (!body.length) throw new InvalidMediaSourceError();
    return body;
  } catch (error) {
    throw toObjectError(error);
  }
}

export async function withMediaSourceStream<T>(
  path: string,
  options: MediaSourceOptions,
  consume: (source: MediaSourceStream) => Promise<T>
): Promise<T> {
  const source = resolveMediaSource(path);
  if (source.kind === 'remote') {
    return withSafeRemoteStream(source.url, options, (remote) =>
      consume({ ...remote, local: false })
    );
  }

  const maximum = options.maxBytes ?? SAFE_REMOTE_FETCH_MAX_BYTES;
  const found = await findUpload(
    source.path,
    async ({ localPath, details }) => {
      if (details.size > maximum) throw new Error('Media source is too large');
      const stream = await openLocalStream(localPath);
      return { localPath, details, stream };
    }
  );
  if (found.key) {
    return withObjectStream(found.key, options, withSafeRemoteStream, consume);
  }
  const { localPath, details, stream } = found.file;
  try {
    return await consume({
      stream,
      size: details.size,
      finalUrl: localPath,
      status: 200,
      headers: new Headers({ 'content-length': String(details.size) }),
      local: true,
    });
  } finally {
    stream.destroy();
  }
}

export async function getMediaSourceMetadata(
  path: string,
  options: MediaSourceOptions = {}
): Promise<{
  size?: number;
  contentType?: string;
  finalUrl: string;
  local: boolean;
}> {
  const source = resolveMediaSource(path);
  if (source.kind === 'remote') {
    return {
      ...(await fetchRemoteMetadata(source.url, options)),
      local: false,
    };
  }
  const found = await findUpload(source.path, async (file) => file);
  if (found.key) return objectMetadata(found.key, options);
  const { localPath, details } = found.file;
  if (details.size > (options.maxBytes ?? SAFE_REMOTE_FETCH_MAX_BYTES)) {
    throw new Error('Media source is too large');
  }
  return { size: details.size, finalUrl: localPath, local: true };
}

export async function withMediaSourceRange<T>(
  path: string,
  options: MediaSourceOptions & {
    start: number;
    end: number;
    totalSize: number;
  },
  consume: (source: MediaSourceStream) => Promise<T>
): Promise<T> {
  const source = resolveMediaSource(path);
  if (source.kind === 'remote') {
    return withSafeRemoteRange(source.url, options, (remote) =>
      consume({ ...remote, local: false })
    );
  }
  const length = options.end - options.start + 1;
  const found = await findUpload(
    source.path,
    async ({ localPath, details }) => {
      if (
        details.size !== options.totalSize ||
        options.start < 0 ||
        options.end < options.start ||
        options.end >= details.size ||
        length > (options.maxBytes ?? SAFE_REMOTE_FETCH_MAX_BYTES)
      ) {
        throw new Error('Invalid media source range');
      }
      const stream = await openLocalStream(localPath, {
        start: options.start,
        end: options.end,
      });
      return { localPath, details, stream };
    }
  );
  if (found.key) {
    return withObjectRange(found.key, options, consume);
  }
  const { localPath, details, stream } = found.file;
  try {
    return await consume({
      stream,
      size: length,
      finalUrl: localPath,
      status: 206,
      headers: new Headers({
        'content-length': String(length),
        'content-range': `bytes ${options.start}-${options.end}/${details.size}`,
      }),
      local: true,
    });
  } finally {
    stream.destroy();
  }
}
