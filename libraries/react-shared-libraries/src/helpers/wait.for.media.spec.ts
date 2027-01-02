import { describe, expect, it, vi } from 'vitest';
import { cancelMedia } from './wait.for.media';

const answer = (status: number, body: unknown = {}) => ({
  ok: status < 400,
  status,
  json: async () => body,
});
const cancel = ['/media/m1/cancel', { method: 'POST' }];
const remove = ['/media/m1', { method: 'DELETE' }];

describe('cancelMedia', () => {
  it.each([
    ['the connection is lost', () => Promise.reject(new Error('offline'))],
    ['the server fails', () => Promise.resolve(answer(502))],
  ])('asks again when %s', async (_, failure) => {
    const fetch = vi
      .fn()
      .mockImplementationOnce(failure)
      .mockResolvedValue(answer(201));
    await cancelMedia(fetch, 'm1', 1);
    expect(fetch.mock.calls).toEqual([cancel, cancel]);
  });

  it('gives up after three failures', async () => {
    const fetch = vi.fn().mockResolvedValue(answer(500));
    await cancelMedia(fetch, 'm1', 1);
    expect(fetch.mock.calls).toEqual([cancel, cancel, cancel]);
  });

  it.each([400, 404, 409])('takes %i for the answer', async (status) => {
    const fetch = vi.fn().mockResolvedValue(answer(status));
    await cancelMedia(fetch, 'm1', 1);
    expect(fetch.mock.calls).toEqual([cancel]);
  });

  it('deletes a media that was finished before the cancel', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(answer(409, { reason: 'finished' }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(answer(200));
    await cancelMedia(fetch, 'm1', 1);
    expect(fetch.mock.calls).toEqual([cancel, remove, remove]);
  });

  it('leaves a media that is in a post', async () => {
    const fetch = vi.fn().mockResolvedValue(answer(409, { reason: 'used' }));
    await cancelMedia(fetch, 'm1', 1);
    expect(fetch.mock.calls).toEqual([cancel]);
  });
});
