import { describe, expect, it, vi } from 'vitest';
import { PostsRepository } from './posts.repository';
import { PostsService } from './posts.service';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2027-01-10T12:00:00Z');

const row = (id: string, more = {}) => ({
  id,
  group: 'group-1',
  parentPostId: null as string | null,
  publishDate: new Date(NOW + DAY),
  intervalInDays: null as number | null,
  image: `[{"id":"media-${id}","path":"https://app.example.test/${id}.jpg"}]`,
  settings: `{"cover":"${id}"}`,
  content: `text of ${id}`,
  ...more,
});

const createService = (
  toPublish: ReturnType<typeof row>[],
  threads: ReturnType<typeof row>[] = []
) => {
  const posts = {
    getPostsToPublish: vi.fn().mockResolvedValue(toPublish),
    getPostsOfGroups: vi.fn().mockResolvedValue(threads),
  };
  const media = {
    getMediaPaths: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, path: `/stored/${id}`, thumbnail: null }))
    ),
  };
  const service = Object.create(PostsService.prototype);
  Object.assign(service, { _postRepository: posts, _mediaService: media });
  return { service: service as PostsService, posts, media };
};

describe('PostsService.getQueuedPosts', () => {
  it('gives everything that can name a file, and the files of the media', async () => {
    const { service, posts } = createService([row('a')]);
    await expect(service.getQueuedPosts(NOW)).resolves.toEqual([
      {
        id: 'a',
        publishAt: NOW + DAY,
        sources: [
          row('a').image,
          row('a').settings,
          row('a').content,
          '/stored/media-a',
        ],
      },
    ]);
    expect(posts.getPostsOfGroups).toHaveBeenCalledWith(['group-1']);
  });

  // moving a post in the calendar changes the date and the state of the first
  // post only
  it('takes the comments of a thread, with the time of its first post', async () => {
    const root = row('root');
    const { service } = createService(
      [root],
      [
        root,
        row('first', {
          parentPostId: 'root',
          publishDate: new Date(NOW - 90 * DAY),
        }),
        row('second', {
          parentPostId: 'first',
          publishDate: new Date(NOW + 90 * DAY),
        }),
      ]
    );
    const queued = await service.getQueuedPosts(NOW);
    expect(queued.map(({ id, publishAt }) => [id, publishAt])).toEqual([
      ['root', NOW + DAY],
      ['first', NOW + DAY],
      ['second', NOW + DAY],
    ]);
  });

  it.each([
    ['before the first time', 5, NOW + 5 * DAY],
    ['a week after it', -7, NOW + 23 * DAY],
    ['right on time', -60, NOW],
  ])('counts the next time of a repeating post %s', async (_n, days, next) => {
    const { service } = createService([
      row('a', {
        publishDate: new Date(NOW + days * DAY),
        intervalInDays: 30,
      }),
    ]);
    expect((await service.getQueuedPosts(NOW))[0].publishAt).toBe(next);
  });

  it('lives with what is not a list of files', async () => {
    const { service, media } = createService([
      row('a', { image: null, settings: null }),
      row('b', { image: '{broken' }),
      row('c', { image: '[null,"text",{"id":7},{"id":"media-c"}]' }),
    ]);
    const queued = await service.getQueuedPosts(NOW);
    expect(queued).toHaveLength(3);
    expect(media.getMediaPaths).toHaveBeenCalledWith(['media-c']);
    expect(queued[2].sources).toContain('/stored/media-c');
  });

  it('asks nothing more when there are no posts', async () => {
    const { service, posts, media } = createService([]);
    await expect(service.getQueuedPosts(NOW)).resolves.toEqual([]);
    expect(posts.getPostsOfGroups).not.toHaveBeenCalled();
    expect(media.getMediaPaths).not.toHaveBeenCalled();
  });
});

describe('PostsRepository', () => {
  it('takes the queue and every repeating post, whatever its state', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const repository = new PostsRepository(
      { model: { post: { findMany } } } as any,
      ...(Array(5).fill({}) as [any, any, any, any, any])
    );
    await repository.getPostsToPublish();
    expect(findMany.mock.calls[0][0].where).toEqual({
      deletedAt: null,
      OR: [{ state: 'QUEUE' }, { intervalInDays: { not: null } }],
    });
  });
});
