import { describe, expect, it, vi } from 'vitest';
import { AutopostService } from './autopost.service';

describe('AutopostService.schedulePost', () => {
  it('saves the text the way cleanContent returns it', async () => {
    const postsService = {
      findFreeDateTime: vi.fn().mockResolvedValue('2026-12-20T12:00:00'),
      cleanContent: vi.fn(() => 'clean'),
      createPost: vi.fn(),
    };
    const service = new AutopostService(
      {} as any,
      {} as any,
      {} as any,
      postsService as any
    );

    await service.schedulePost({
      description: 'one\ntwo',
      load: { url: 'https://example.com/a' },
      integrations: [
        { id: 'i-1', organizationId: 'org-1', providerIdentifier: 'slack' },
      ],
    } as any);

    expect(postsService.cleanContent).toHaveBeenCalledWith(
      'one\n\ntwo\n\nhttps://example.com/a'
    );
    expect(
      postsService.createPost.mock.calls[0][1].posts[0].value[0].content
    ).toBe('clean');
  });
});
