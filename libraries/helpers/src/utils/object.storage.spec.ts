import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ObjectStorageUnavailableError,
  objectStorageConfig,
  objectStorageKey,
  replaceObjectWithEmpty,
  signObjectUrl,
} from './object.storage';
import { startObjectStorage } from './object.storage.test.server';

const name = (length: number) => 'a1'.repeat(33).slice(0, length);
const VARIABLES = [
  'OBJECT_STORAGE_ENDPOINT',
  'OBJECT_STORAGE_REGION',
  'OBJECT_STORAGE_BUCKET',
  'OBJECT_STORAGE_ACCESS_KEY',
  'OBJECT_STORAGE_SECRET_KEY',
];

describe('object storage settings', () => {
  let error: ReturnType<typeof vi.spyOn>;
  const configure = () => {
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('OBJECT_STORAGE_ENDPOINT', 'https://storage.example.test');
    vi.stubEnv('OBJECT_STORAGE_REGION', 'region-1');
    vi.stubEnv('OBJECT_STORAGE_BUCKET', 'bucket');
    vi.stubEnv('OBJECT_STORAGE_ACCESS_KEY', 'access');
    vi.stubEnv('OBJECT_STORAGE_SECRET_KEY', 'top-secret');
  };
  beforeEach(() => {
    error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    error.mockRestore();
  });

  it('is off without the variables', () => {
    for (const variable of VARIABLES) vi.stubEnv(variable, '');
    expect(objectStorageConfig()).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });

  it('is on with all five variables', () => {
    configure();
    expect(objectStorageConfig()).toMatchObject({
      endpoint: 'https://storage.example.test',
      region: 'region-1',
      bucket: 'bucket',
    });
  });

  it.each(VARIABLES)('is off and says so without %s', (variable) => {
    configure();
    vi.stubEnv(variable, '');
    expect(objectStorageConfig()).toBeUndefined();
    expect(objectStorageConfig()).toBeUndefined();
    // once per set of missing variables, not on every file
    expect(error).toHaveBeenCalledOnce();
    expect(String(error.mock.calls[0])).toContain(variable);
    expect(String(error.mock.calls[0])).not.toContain('top-secret');
  });

  it('is off and says so when the endpoint is not an address', () => {
    configure();
    vi.stubEnv('OBJECT_STORAGE_ENDPOINT', 'storage.example.test');
    expect(objectStorageConfig()).toBeUndefined();
    expect(String(error.mock.calls[0])).toContain('OBJECT_STORAGE_ENDPOINT');
  });

  it('does not read the variables with another storage provider', () => {
    configure();
    vi.stubEnv('STORAGE_PROVIDER', 'cloudflare');
    vi.stubEnv('OBJECT_STORAGE_BUCKET', '');
    expect(objectStorageConfig()).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });
});

describe('object storage key', () => {
  beforeEach(() => vi.stubEnv('UPLOAD_DIRECTORY', '/uploads'));
  afterEach(() => vi.unstubAllEnvs());

  it.each(
    [
      'jpg jpeg png gif webp avif bmp tif tiff mp4'.split(' '),
      'mp1 mp2 mp3 m4a m4b f4a f4b wav ogg oga'.split(' '),
    ].flat()
  )('is the path of the link for .%s', (extension) => {
    const path = `2027/01/02/${name(32)}.${extension}`;
    expect(objectStorageKey(`/uploads/${path}`)).toBe(path);
  });

  it.each([32, 33, 64])('takes a name of %i characters', (length) => {
    const path = `2027/01/02/${name(length)}.jpg`;
    expect(objectStorageKey(`/uploads/${path}`)).toBe(path);
    expect(objectStorageKey(`/uploads/large/${path}`)).toBe(`large/${path}`);
  });

  it.each([
    ['a short name', `/uploads/2027/01/02/${name(31)}.jpg`],
    ['a long name', `/uploads/2027/01/02/${name(65)}.jpg`],
    [
      'a name that is not hexadecimal',
      `/uploads/2027/01/02/${'z'.repeat(32)}.jpg`,
    ],
    ['a year that no upload has', `/uploads/1999/01/02/${name(32)}.jpg`],
    ['a MOV', `/uploads/2027/01/02/${name(32)}.mov`],
    ['an unknown type', `/uploads/2027/01/02/${name(32)}.html`],
    ['no type', `/uploads/2027/01/02/${name(32)}`],
    ['another folder', `/uploads/other/2027/01/02/${name(32)}.jpg`],
    ['a file without a date', `/uploads/${name(32)}.jpg`],
    ['a directory elsewhere', `/other/2027/01/02/${name(32)}.jpg`],
    ['a similar directory', `/uploads-old/2027/01/02/${name(32)}.jpg`],
    ['a line break at the end', `/uploads/2027/01/02/${name(32)}.jpg\n`],
  ])('is not there for %s', (_name, file) => {
    expect(objectStorageKey(file)).toBeUndefined();
  });

  it('is not there without the uploads directory', () => {
    vi.stubEnv('UPLOAD_DIRECTORY', '');
    expect(objectStorageKey(`/2027/01/02/${name(32)}.jpg`)).toBeUndefined();
  });
});

describe('object storage requests', () => {
  const key = `2027/01/02/${name(32)}.jpg`;
  let storage: Awaited<ReturnType<typeof startObjectStorage>>;
  beforeEach(async () => {
    storage = await startObjectStorage();
    storage.configure();
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await storage.stop();
  });

  it('signs a link for an hour, its own for every method', async () => {
    const get = new URL(await signObjectUrl('GET', key));
    const head = new URL(await signObjectUrl('HEAD', key));
    expect(get.pathname).toBe(`/uploads-bucket/${key}`);
    expect(get.searchParams.get('X-Amz-Expires')).toBe('3600');
    expect(get.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    expect(get.searchParams.get('X-Amz-Signature')).not.toBe(
      head.searchParams.get('X-Amz-Signature')
    );
    expect(get.href).not.toContain('test-secret');
  });

  it('replaces an object with an empty one, also when there is none', async () => {
    storage.put(key, 'picture');
    await replaceObjectWithEmpty(key);
    expect(storage.objects.get(key)!.body).toHaveLength(0);

    storage.objects.clear();
    await replaceObjectWithEmpty(key);
    expect(storage.objects.get(key)!.body).toHaveLength(0);
    for (const { headers } of storage.requests) {
      expect(headers['x-amz-acl']).toBeUndefined();
    }
  });

  it.each([403, 404, 500])(
    'fails when the storage answers %i',
    async (status) => {
      storage.fail(status);
      const error = await replaceObjectWithEmpty(key).catch((err) => err);
      expect(error).toBeInstanceOf(ObjectStorageUnavailableError);
      expect(`${error.stack}${JSON.stringify(error)}`).not.toMatch(
        /test-access|Signature|Credential/
      );
      expect(error.cause).toBeUndefined();
    }
  );
});
