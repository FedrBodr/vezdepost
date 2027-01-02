import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPublicKey } from 'nostr-tools';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { NostrProvider } from './nostr.provider';
import { SkoolProvider } from './skool.provider';

// Connected channels keep working whatever format their credentials are in.
describe('stored channel credentials', () => {
  beforeEach(() => {
    vi.stubEnv('JWT_SECRET', 'test-secret');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const cookies = { client_id: 'client-fixture', auth_token: 'auth-fixture' };

  it.each([
    ['encrypted', () => AuthService.fixedEncryption(JSON.stringify(cookies))],
    ['signed', () => AuthService.signJWT(cookies)],
  ])('Skool reads %s cookies', async (_name, store) => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => ({
      json: async () => ({
        groups: [{ id: 1, metadata: { display_name: 'Group' } }],
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new SkoolProvider().groups('', {}, 'account', {
        customInstanceDetails: store(),
      } as never)
    ).resolves.toEqual([{ id: '1', name: 'Group' }]);
    expect(fetchMock.mock.calls[0][1]).toEqual({
      headers: { Cookie: 'auth_token=auth-fixture; client_id=client-fixture' },
    });
  });

  it('Nostr publishes with the stored key', async () => {
    const privateKey = '1'.repeat(64);
    const provider = new NostrProvider();
    const publish = vi
      .spyOn(provider as any, 'publish')
      .mockResolvedValue('event-id');

    await provider.post(
      'account',
      AuthService.signJWT({ password: privateKey }),
      [{ id: 'post-1', message: 'Hello', settings: {} }] as never
    );
    expect(publish).toHaveBeenCalledWith(
      'account',
      expect.objectContaining({
        content: 'Hello',
        pubkey: getPublicKey(Uint8Array.from(Buffer.from(privateKey, 'hex'))),
      })
    );
  });
});
