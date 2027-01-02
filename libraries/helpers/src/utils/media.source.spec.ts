import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import * as fsPromises from 'node:fs/promises';
import {
  authorizeMediaSource,
  getMediaSourceMetadata,
  readMediaSourceBuffer,
  removeLocalUploadFile,
  withMediaSourceRange,
} from './media.source';
import { SAFE_REMOTE_IMAGE_FETCH_MAX_BYTES } from './ssrf.safe.fetch';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});

describe('MediaSource local and remote boundary', () => {
  let uploadDirectory: string;
  let outsideDirectory: string;

  beforeEach(() => {
    uploadDirectory = mkdtempSync(join(tmpdir(), 'postiz-media-source-'));
    outsideDirectory = mkdtempSync(join(tmpdir(), 'postiz-media-outside-'));
    mkdirSync(join(uploadDirectory, 'nested'));
    writeFileSync(
      join(uploadDirectory, 'nested', 'clip.mp4'),
      Buffer.from([1, 2, 3, 4])
    );
    vi.stubEnv('UPLOAD_DIRECTORY', uploadDirectory);
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(uploadDirectory, { recursive: true, force: true });
    rmSync(outsideDirectory, { recursive: true, force: true });
  });

  it('reads confined local paths and exact app-owned URLs without network I/O', async () => {
    await expect(
      readMediaSourceBuffer('nested/clip.mp4', {
        maxBytes: 4,
      })
    ).resolves.toEqual(Buffer.from([1, 2, 3, 4]));

    await expect(
      readMediaSourceBuffer(join(uploadDirectory, 'nested', 'clip.mp4'), {
        maxBytes: 4,
      })
    ).resolves.toEqual(Buffer.from([1, 2, 3, 4]));

    await expect(
      readMediaSourceBuffer(
        'https://app.example.test/uploads/nested/clip.mp4',
        { maxBytes: 4 }
      )
    ).resolves.toEqual(Buffer.from([1, 2, 3, 4]));
  });

  it('rejects local traversal and local files over the configured limit', async () => {
    await expect(
      readMediaSourceBuffer('../secret.mp4', {
        maxBytes: 4,
      })
    ).rejects.toThrow(/invalid media source/i);
    await expect(
      readMediaSourceBuffer('nested/clip.mp4', {
        maxBytes: 3,
      })
    ).rejects.toThrow(/too large/i);
  });

  it('accepts the exact image metadata cap and rejects one byte over it', async () => {
    writeFileSync(
      join(uploadDirectory, 'nested', 'exact.jpg'),
      Buffer.alloc(SAFE_REMOTE_IMAGE_FETCH_MAX_BYTES)
    );
    writeFileSync(
      join(uploadDirectory, 'nested', 'oversize.jpg'),
      Buffer.alloc(SAFE_REMOTE_IMAGE_FETCH_MAX_BYTES + 1)
    );

    await expect(
      readMediaSourceBuffer('nested/exact.jpg', {
        maxBytes: SAFE_REMOTE_IMAGE_FETCH_MAX_BYTES,
      })
    ).resolves.toHaveLength(SAFE_REMOTE_IMAGE_FETCH_MAX_BYTES);
    await expect(
      readMediaSourceBuffer('nested/oversize.jpg', {
        maxBytes: SAFE_REMOTE_IMAGE_FETCH_MAX_BYTES,
      })
    ).rejects.toThrow(/too large/i);
  });

  it('rejects a symlink that escapes the upload directory', async () => {
    writeFileSync(join(outsideDirectory, 'secret.mp4'), Buffer.from([9]));
    symlinkSync(
      join(outsideDirectory, 'secret.mp4'),
      join(uploadDirectory, 'nested', 'escaped.mp4')
    );

    await expect(
      readMediaSourceBuffer('nested/escaped.mp4', { maxBytes: 1 })
    ).rejects.toThrow(/invalid media source/i);
  });

  it('rejects a confined directory rather than authorizing it as media', async () => {
    mkdirSync(join(uploadDirectory, 'nested', 'fake.jpg'));

    await expect(authorizeMediaSource('nested/fake.jpg')).rejects.toThrow(
      /invalid media source/i
    );
  });

  it('preserves transient local realpath failures for the caller to retry', async () => {
    const realpathMock = vi.mocked(fsPromises.realpath) as any;
    const realpath = realpathMock.getMockImplementation();
    const transientError = Object.assign(new Error('storage I/O failure'), {
      code: 'EIO',
    });
    realpathMock.mockImplementation(async (path: unknown, options: unknown) => {
      if (String(path).endsWith('clip.mp4')) throw transientError;
      return realpath(path, options);
    });

    try {
      await expect(authorizeMediaSource('nested/clip.mp4')).rejects.toBe(
        transientError
      );
    } finally {
      realpathMock.mockImplementation(realpath);
    }
  });

  it('provides local metadata and an exact ranged stream', async () => {
    await expect(
      getMediaSourceMetadata('nested/clip.mp4', {
        maxBytes: 4,
      })
    ).resolves.toMatchObject({ size: 4, local: true });

    const range = await withMediaSourceRange(
      'nested/clip.mp4',
      { start: 1, end: 2, totalSize: 4 },
      async ({ stream }: any) => {
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(Buffer.from(chunk));
        return Buffer.concat(chunks);
      }
    );
    expect(range).toEqual(Buffer.from([2, 3]));
  });

  it('does not treat a deceptive app-host suffix as a local upload URL', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([9]), {
        status: 200,
        headers: { 'content-length': '1' },
      })
    );
    const lookup = vi.fn(async () => [
      { address: '93.184.216.34', family: 4 as const },
    ]);

    await expect(
      readMediaSourceBuffer(
        'https://app.example.test.attacker/nested/clip.mp4',
        { fetchImpl, lookup, maxBytes: 1 }
      )
    ).resolves.toEqual(Buffer.from([9]));
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});

describe('attacker URL ingestion MediaSource contract', () => {
  it.each([
    ['libraries/nestjs-libraries/src/upload/local.storage.ts', /fetch\(path/],
    [
      'libraries/nestjs-libraries/src/upload/cloudflare.storage.ts',
      /fetch\(path/,
    ],
    [
      'apps/backend/src/public-api/routes/v1/public.integrations.controller.ts',
      /fetch\(body\.url/,
    ],
    [
      'libraries/nestjs-libraries/src/chat/tools/upload.from.url.tool.ts',
      /fetch\(inputData\.url/,
    ],
  ])('%s routes its remote source through MediaSource', (file, forbidden) => {
    expect(readFileSync(resolve(process.cwd(), file), 'utf8')).not.toMatch(
      forbidden as RegExp
    );
  });
});

describe('removeLocalUploadFile', () => {
  let root: string;
  let uploads: string;
  let warn: ReturnType<typeof vi.spyOn>;
  const put = (...path: string[]) => {
    const file = join(root, ...path);
    mkdirSync(resolve(file, '..'), { recursive: true });
    writeFileSync(file, 'x');
    return file;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'postiz-remove-'));
    uploads = join(root, 'uploads');
    mkdirSync(uploads);
    vi.stubEnv('UPLOAD_DIRECTORY', uploads);
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    warn.mockRestore();
    rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ['a filesystem path', () => join(uploads, '2027/01/a b.mp4')],
    ['a path relative to the uploads', () => '2027/01/a b.mp4'],
    [
      'the public URL with encoded characters',
      () => 'https://app.example.test/uploads/2027/01/a%20b.mp4',
    ],
  ])('removes a file given as %s', async (_name, path) => {
    const file = put('uploads', '2027/01/a b.mp4');
    const neighbour = put('uploads', '2027/01/c.mp4');
    await expect(removeLocalUploadFile(path())).resolves.toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(neighbour)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('works when the uploads directory itself is a symbolic link', async () => {
    const file = put('disk', 'a.mp4');
    symlinkSync(join(root, 'disk'), join(root, 'linked'));
    vi.stubEnv('UPLOAD_DIRECTORY', join(root, 'linked'));
    await expect(
      removeLocalUploadFile('https://app.example.test/uploads/a.mp4')
    ).resolves.toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it.each([
    ['dots in a filesystem path', () => `${uploads}/../secret.mp4`],
    ['dots in a relative path', () => '../secret.mp4'],
    ['an absolute path elsewhere', () => join(root, 'secret.mp4')],
    [
      'encoded dots in the public URL',
      () => 'https://app.example.test/uploads/%2e%2e%2fsecret.mp4',
    ],
    ['encoded dots in a path', () => '%2e%2e/secret.mp4'],
    ['a broken encoding', () => '%E0%A4%A/secret.mp4'],
    ['a zero byte', () => `${uploads}/kept.mp4\0`],
    ['a directory with a similar name', () => join(root, 'uploads-old/a.mp4')],
    [
      'a URL with a similar name',
      () => 'https://app.example.test/uploads-old/a.mp4',
    ],
    ['an external URL', () => 'https://cdn.example.test/uploads/kept.mp4'],
    ['another scheme', () => `file://${root}/secret.mp4`],
    ['an empty path', () => ''],
    ['no path', () => undefined as any],
    ['the uploads directory', () => uploads],
    ['the uploads directory with a slash', () => `${uploads}/`],
    ['the public URL of the directory', () => 'https://app.example.test/uploads/'],
    ['a directory inside', () => join(uploads, 'nested')],
    ['a link to a file outside', () => join(uploads, 'link.mp4')],
    ['a link to a file inside', () => join(uploads, 'inner.mp4')],
    ['a file behind a linked directory', () => join(uploads, 'out/secret.mp4')],
  ])('refuses %s', async (_name, path) => {
    const files = [
      put('secret.mp4'),
      put('uploads-old', 'a.mp4'),
      put('uploads', 'kept.mp4'),
      put('uploads', 'nested', 'a.mp4'),
    ];
    symlinkSync(join(root, 'secret.mp4'), join(uploads, 'link.mp4'));
    symlinkSync(join(uploads, 'kept.mp4'), join(uploads, 'inner.mp4'));
    symlinkSync(root, join(uploads, 'out'));

    await expect(removeLocalUploadFile(path())).resolves.toBe(false);
    expect(files.filter((file) => !existsSync(file))).toEqual([]);
    expect(existsSync(join(uploads, 'link.mp4'))).toBe(true);
    expect(existsSync(join(uploads, 'inner.mp4'))).toBe(true);
    // the warning names neither the path nor the file
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0])).not.toMatch(/mp4|secret|postiz-remove/);
  });

  it('refuses when the uploads directory is not there', async () => {
    vi.stubEnv('UPLOAD_DIRECTORY', join(root, 'unmounted'));
    await expect(
      removeLocalUploadFile('https://app.example.test/uploads/a.mp4')
    ).resolves.toBe(false);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('refuses everything without an uploads directory', async () => {
    const file = put('uploads', 'a.mp4');
    vi.stubEnv('UPLOAD_DIRECTORY', '');
    await expect(removeLocalUploadFile(file)).resolves.toBe(false);
    expect(existsSync(file)).toBe(true);
  });

  it.each(['gone.mp4', 'no-such-directory/gone.mp4'])(
    'takes a file that is already gone for removed (%s)',
    async (name) => {
      await expect(removeLocalUploadFile(join(uploads, name))).resolves.toBe(
        true
      );
      expect(warn).not.toHaveBeenCalled();
    }
  );
});
