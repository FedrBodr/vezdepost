import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { PinterestProvider } from './pinterest.provider';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PinterestProvider boards', () => {
  it('asks for a token refresh instead of reporting no boards on an expired token', async () => {
    fetchMock.mockResolvedValue(
      new Response('{"code":2,"message":"Authentication failed."}', {
        status: 401,
      })
    );

    await expect(
      new PinterestProvider().boards('expired-token')
    ).rejects.toBeInstanceOf(RefreshToken);
  });

  it('lists the boards of the account', async () => {
    fetchMock.mockResolvedValue(
      new Response('{"items":[{"id":"1","name":"Ideas","privacy":"PUBLIC"}]}')
    );

    await expect(
      new PinterestProvider().boards('valid-token')
    ).resolves.toEqual([{ id: '1', name: 'Ideas' }]);
  });
});
