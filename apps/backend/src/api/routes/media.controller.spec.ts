import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaController } from './media.controller';

const org = { id: 'org-1' } as any;

describe('MediaController.saveMedia', () => {
  const saveFile = vi.fn().mockResolvedValue({ id: 'm1' });
  const save = (name: string) =>
    new MediaController({ saveFile } as any, null as any).saveMedia(
      org,
      {} as any,
      name,
      'a.mp4'
    );

  beforeEach(() => {
    saveFile.mockClear();
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('UPLOAD_DIRECTORY', '/uploads');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('saves the address of a file in the bucket', async () => {
    vi.stubEnv('CLOUDFLARE_BUCKET_URL', 'https://bucket.test');
    await expect(save('a.mp4')).resolves.toEqual({ id: 'm1' });
    expect(saveFile).toHaveBeenCalledWith(
      'org-1',
      'a.mp4',
      'https://bucket.test/a.mp4',
      'a.mp4'
    );
  });

  it.each([undefined, ''])(
    'saves nothing without a bucket (%j)',
    async (bucket) => {
      vi.stubEnv('CLOUDFLARE_BUCKET_URL', bucket as any);
      await expect(save('uploads/a.mp4')).resolves.toBe(false);
      expect(saveFile).not.toHaveBeenCalled();
    }
  );
});
