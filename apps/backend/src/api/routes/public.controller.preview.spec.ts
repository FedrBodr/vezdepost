import { describe, expect, it, vi } from 'vitest';
import { PublicController } from './public.controller';

vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
}));

describe('PublicController.getPreview', () => {
  it('returns the public text of the post and of its comments', async () => {
    const postsService = {
      getPostsRecursively: vi.fn().mockResolvedValue([
        { id: 'post-1', content: 'one', batchId: 'b' },
        { id: 'post-2', content: 'two', batchId: 'b' },
      ]),
      publicPreviewContent: vi.fn((content: string) =>
        content === 'one'
          ? { content: 'clean', hiddenImages: 1 }
          : { content }
      ),
    };
    const controller = new PublicController(
      {} as any,
      {} as any,
      postsService as any,
      {} as any,
      {} as any
    );

    await expect(controller.getPreview('post-1')).resolves.toEqual([
      { id: 'post-1', content: 'clean', hiddenImages: 1 },
      { id: 'post-2', content: 'two' },
    ]);
  });
});
