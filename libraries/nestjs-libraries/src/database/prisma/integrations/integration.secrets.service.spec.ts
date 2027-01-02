import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import {
  PrismaRepository,
  PrismaService,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { IntegrationSecretsRepository } from './integration.secrets.repository';
import {
  checkIntegrationSecrets,
  IntegrationSecretsService,
} from './integration.secrets.service';

const key = (byte: number) => Buffer.alloc(32, byte).toString('base64');

beforeEach(() => {
  vi.stubEnv('JWT_SECRET', 'jwt-secret-fixture');
  vi.stubEnv('INTEGRATION_SECRETS_KEYS', key(1));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('assertReadable', () => {
  const assertWith = (counts: {
    tokens: number;
    foreignTokens: number;
    foreignChannels: number;
  }) => {
    const countForeign = vi.fn().mockResolvedValue(counts);
    return {
      countForeign,
      result: new IntegrationSecretsService({
        countForeign,
      } as never).assertReadable(),
    };
  };

  it('starts on an empty database', async () => {
    await expect(
      assertWith({ tokens: 0, foreignTokens: 0, foreignChannels: 0 }).result
    ).resolves.toMatchObject({ foreignChannels: 0 });
  });

  it('starts when half of the channels at most need an unknown key', async () => {
    await expect(
      assertWith({ tokens: 4, foreignTokens: 2, foreignChannels: 2 }).result
    ).resolves.toMatchObject({ foreignChannels: 2 });
  });

  it('refuses to start when most channels need an unknown key', async () => {
    await expect(
      assertWith({ tokens: 3, foreignTokens: 2, foreignChannels: 2 }).result
    ).rejects.toThrow('2 of 3');
  });

  it('asks about every key it can open with', async () => {
    vi.stubEnv('INTEGRATION_SECRETS_KEYS', `${key(1)},${key(2)}`);
    const { countForeign, result } = assertWith({
      tokens: 0,
      foreignTokens: 0,
      foreignChannels: 0,
    });
    await result;

    expect(countForeign).toHaveBeenCalledWith([
      ...AuthService.secretKeys().keys.keys(),
    ]);
    expect(countForeign.mock.calls[0][0]).toHaveLength(3);
  });

  it('refuses a broken setting before it reads anything', async () => {
    vi.stubEnv('INTEGRATION_SECRETS_KEYS', 'broken');
    const { countForeign, result } = assertWith({
      tokens: 0,
      foreignTokens: 0,
      foreignChannels: 0,
    });

    await expect(result).rejects.toThrow('INTEGRATION_SECRETS_KEYS');
    expect(countForeign).not.toHaveBeenCalled();
  });
});

// An empty database with the schema pushed, its name has to contain "test":
//   DATABASE_URL=$SECRETS_TEST_DATABASE_URL pnpm run prisma-db-push
const url = process.env.SECRETS_TEST_DATABASE_URL;

describe.skipIf(!url)('on a real Postgres', () => {
  let prisma: PrismaService;
  let repository: IntegrationSecretsRepository;
  let service: IntegrationSecretsService;
  let org: string;

  beforeAll(async () => {
    if (!new URL(url!).pathname.includes('test')) {
      throw new Error('SECRETS_TEST_DATABASE_URL is not a test database');
    }
    process.env.DATABASE_URL = url;
    prisma = new PrismaService();
    await prisma.$connect();
    if (await prisma.organization.count()) {
      throw new Error('SECRETS_TEST_DATABASE_URL is not empty');
    }
    org = (await prisma.organization.create({ data: { name: 'test' } })).id;
  });

  beforeEach(() => {
    repository = new IntegrationSecretsRepository(
      new PrismaRepository(prisma),
      new PrismaRepository(prisma),
      new PrismaRepository(prisma)
    );
    service = new IntegrationSecretsService(repository);
  });

  const clear = async () => {
    await prisma.errors.deleteMany();
    await prisma.post.deleteMany();
    await prisma.integration.deleteMany();
  };
  afterEach(clear);
  afterAll(async () => {
    await clear();
    await prisma.organization.deleteMany();
    await prisma.$disconnect();
  });

  const updatedAt = new Date('2026-01-02T03:04:05.678Z');
  const add = async (
    id: string,
    data: Partial<{
      token: string;
      refreshToken: string | null;
      customInstanceDetails: string | null;
      deletedAt: Date;
      updatedAt: Date | null;
      providerIdentifier: string;
    }>
  ) => {
    await prisma.integration.create({
      data: {
        id,
        internalId: id,
        organizationId: org,
        name: id,
        type: 'social',
        providerIdentifier: 'vk',
        token: 'plain-fixture',
        updatedAt,
        ...data,
      },
    });
  };
  const rows = async () =>
    Object.fromEntries(
      (await prisma.integration.findMany()).map((row) => [row.id, row])
    );
  const seal = (value: string, field: 'token' | 'refreshToken' = 'token') =>
    AuthService.sealSecret(value, field)!;

  describe('the check at the start', () => {
    it('passes on an empty database', async () => {
      await expect(checkIntegrationSecrets()).resolves.toBeUndefined();
    });

    it('passes with one planted value among ordinary channels', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      await add('a', {});
      await add('b', { token: seal('sealed-fixture') });
      await add('planted', { token: 'enc:v1:zz:AAAA' });

      await expect(checkIntegrationSecrets()).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledWith(expect.stringContaining('1'));
    });

    it('fails when the key belongs to another installation', async () => {
      await add('a', { token: seal('a-fixture') });
      await add('b', { token: seal('b-fixture') });
      await add('deleted', { deletedAt: new Date() });
      await add('deleted-2', { deletedAt: new Date() });
      await add('deleted-3', { deletedAt: new Date() });
      vi.stubEnv('INTEGRATION_SECRETS_KEYS', key(2));

      await expect(checkIntegrationSecrets()).rejects.toThrow('2 of 2');
    });
  });

  it('--check counts by platform and prints no values', async () => {
    await add('a', { refreshToken: seal('r-fixture', 'refreshToken') });
    await add('b', { providerIdentifier: 'x', token: seal('t-fixture') });
    await add('c', { providerIdentifier: 'x', token: 'enc:v1:zz:AAAA' });
    const post = await prisma.post.create({
      data: {
        publishDate: new Date(),
        organizationId: org,
        integrationId: 'a',
        content: '',
        group: 'g',
        error: '{"cause":{"body":"token=p-fixture"}}',
      },
    });
    for (const body of ['[{"token":"e-fixture"}]', '[{"id":"1"}]', '{}']) {
      await prisma.errors.create({
        data: {
          message: 'Text',
          platform: 'vk',
          organizationId: org,
          postId: post.id,
          body,
        },
      });
    }

    const { active } = AuthService.secretKeys();
    const report = await service.check();

    expect(report).toEqual({
      key: { active, source: 'INTEGRATION_SECRETS_KEYS' },
      platforms: {
        vk: {
          channels: 1,
          plain: 1,
          sealed: { [active]: 1 },
          empty: 1,
          unreadable: 0,
        },
        x: {
          channels: 2,
          plain: 0,
          sealed: { [active]: 1 },
          empty: 4,
          unreadable: 1,
        },
      },
      errors: { rows: 3, toClean: 1 },
      posts: { rows: 1, toClean: 1 },
    });
    expect(JSON.stringify(report)).not.toContain('fixture');
  });

  describe('--unseal', () => {
    it('returns every value byte for byte and keeps updatedAt', async () => {
      await add('a', {
        token: seal('a & значение-fixture'),
        refreshToken: seal('r&&&&device', 'refreshToken'),
      });
      await add('deleted', {
        token: seal('deleted-fixture'),
        deletedAt: new Date(),
      });
      await add('null-date', { token: seal('null-fixture'), updatedAt: null });
      await add('plain', { refreshToken: '' });
      const before = await rows();

      await expect(service.unseal()).resolves.toEqual({
        changed: 3,
        busy: 0,
        unreadable: [],
      });

      const after = await rows();
      expect(after).toEqual({
        ...before,
        a: {
          ...before.a,
          token: 'a & значение-fixture',
          refreshToken: 'r&&&&device',
        },
        deleted: { ...before.deleted, token: 'deleted-fixture' },
        'null-date': { ...before['null-date'], token: 'null-fixture' },
      });
      expect(after.a.updatedAt).toEqual(updatedAt);
      expect(after['null-date'].updatedAt).toBeNull();

      await expect(service.unseal()).resolves.toMatchObject({ changed: 0 });
      expect(await rows()).toEqual(after);
    });

    it('goes past one page', async () => {
      const token = seal('many-fixture');
      await prisma.integration.createMany({
        data: Array.from({ length: 205 }, (_, i) => ({
          id: `many-${i}`,
          internalId: `many-${i}`,
          organizationId: org,
          name: 'many',
          type: 'social',
          providerIdentifier: 'vk',
          token,
        })),
      });

      await expect(service.unseal()).resolves.toMatchObject({ changed: 205 });
      expect(
        await prisma.integration.count({ where: { token: 'many-fixture' } })
      ).toBe(205);
    });

    it('continues after it was interrupted', async () => {
      await add('a', { token: seal('a-fixture') });
      await add('b', { token: seal('b-fixture') });
      const replace = repository.replaceSecrets.bind(repository);
      vi.spyOn(repository, 'replaceSecrets')
        .mockImplementationOnce(replace)
        .mockRejectedValueOnce(new Error('connection lost'));

      await expect(service.unseal()).rejects.toThrow('connection lost');
      expect(AuthService.isSealed((await rows()).b.token)).toBe(true);

      await expect(service.unseal()).resolves.toMatchObject({ changed: 1 });
      expect((await rows()).a.token).toBe('a-fixture');
      expect((await rows()).b.token).toBe('b-fixture');
    });

    it('never overwrites a token saved between the read and the write', async () => {
      await add('a', { token: seal('old-fixture') });
      const replace = repository.replaceSecrets.bind(repository);
      vi.spyOn(repository, 'replaceSecrets').mockImplementationOnce(
        async (...args) => {
          await prisma.integration.update({
            where: { id: 'a' },
            data: { token: seal('new-fixture') },
          });
          return replace(...args);
        }
      );

      await expect(service.unseal()).resolves.toMatchObject({
        changed: 1,
        busy: 0,
      });
      expect((await rows()).a.token).toBe('new-fixture');
    });

    it('gives up on a channel that is always busy', async () => {
      await add('a', { token: seal('a-fixture') });
      const replace = vi
        .spyOn(repository, 'replaceSecrets')
        .mockResolvedValue(false);

      await expect(service.unseal()).resolves.toMatchObject({
        changed: 0,
        busy: 1,
      });
      expect(replace).toHaveBeenCalledTimes(3);
    });

    it('skips what it cannot read and names only the channel', async () => {
      await add('a', { token: seal('a-fixture') });
      await add('planted', { token: 'enc:v1:zz:AAAA' });

      await expect(service.unseal()).resolves.toEqual({
        changed: 1,
        busy: 0,
        unreadable: ['planted'],
      });
      expect((await rows()).planted.token).toBe('enc:v1:zz:AAAA');
    });
  });

  describe('--apply', () => {
    it('seals every plain value and keeps updatedAt, deleted channels too', async () => {
      await add('a', {
        refreshToken: 'r&&&&device',
        customInstanceDetails: 'd',
      });
      await add('deleted', { deletedAt: new Date() });
      await add('empty', { token: '', refreshToken: '' });
      await add('null-date', { updatedAt: null });
      await add('half', { refreshToken: seal('r-fixture', 'refreshToken') });
      const before = await rows();

      await expect(service.apply()).resolves.toEqual({
        changed: 4,
        busy: 0,
        unreadable: [],
      });

      const after = await rows();
      for (const id of Object.keys(before)) {
        const { token, refreshToken, customInstanceDetails } = before[id];
        expect(AuthService.openIntegration(after[id])).toEqual({
          ...before[id],
          token,
          refreshToken: AuthService.openSecret(refreshToken, 'refreshToken'),
          customInstanceDetails,
        });
      }
      // a sealed value is not sealed again, an empty one stays empty
      expect(after.half.refreshToken).toBe(before.half.refreshToken);
      expect(after.empty).toEqual(before.empty);
      const report = await service.check();
      expect(report.platforms.vk).toMatchObject({ plain: 0, unreadable: 0 });

      await expect(service.apply()).resolves.toMatchObject({ changed: 0 });
      expect(await rows()).toEqual(after);
    });

    it('goes platform by platform and stops at the limit', async () => {
      await add('x', { providerIdentifier: 'x' });
      await add('max', { providerIdentifier: 'max' });
      for (const id of ['vk-1', 'vk-2', 'vk-3']) {
        await add(id, {});
      }
      const sealed = async () =>
        Object.values(await rows())
          .filter((row) => AuthService.isSealed(row.token))
          .map((row) => row.id)
          .sort();

      await service.apply({ providers: ['max', 'x'] });
      expect(await sealed()).toEqual(['max', 'x']);

      await expect(
        service.apply({ providers: ['vk'], limit: 2 })
      ).resolves.toMatchObject({ changed: 2 });
      expect(await sealed()).toEqual(['max', 'vk-1', 'vk-2', 'x']);

      await expect(service.apply()).resolves.toMatchObject({ changed: 1 });
    });

    it('continues after it was interrupted', async () => {
      await add('a', {});
      await add('b', {});
      const replace = repository.replaceSecrets.bind(repository);
      vi.spyOn(repository, 'replaceSecrets')
        .mockImplementationOnce(replace)
        .mockRejectedValueOnce(new Error('connection lost'));

      await expect(service.apply()).rejects.toThrow('connection lost');
      expect((await rows()).b.token).toBe('plain-fixture');

      await expect(service.apply()).resolves.toMatchObject({ changed: 1 });
      expect(
        Object.values(await rows()).map((row) =>
          AuthService.openSecret(row.token, 'token')
        )
      ).toEqual(['plain-fixture', 'plain-fixture']);
    });

    it.each([
      ['plain, by the previous version', 'new-fixture'],
      ['sealed, by this version', undefined],
    ])(
      'keeps a one-time pair refreshed between the read and the write: %s',
      async (_name, plain) => {
        await add('a', { refreshToken: 'old-refresh-fixture' });
        const replace = repository.replaceSecrets.bind(repository);
        vi.spyOn(repository, 'replaceSecrets').mockImplementationOnce(
          async (...args) => {
            await prisma.integration.update({
              where: { id: 'a' },
              data: {
                token: plain ?? seal('new-fixture'),
                refreshToken: plain
                  ? 'new-refresh-fixture'
                  : seal('new-refresh-fixture', 'refreshToken'),
              },
            });
            return replace(...args);
          }
        );

        await expect(service.apply()).resolves.toMatchObject({ busy: 0 });
        expect(AuthService.openIntegration((await rows()).a)).toMatchObject({
          token: 'new-fixture',
          refreshToken: 'new-refresh-fixture',
        });
      }
    );

    it('leaves alone what it cannot read and refuses to start with a wrong key', async () => {
      await add('planted', { refreshToken: 'enc:v1:zz:AAAA' });
      await expect(service.apply()).resolves.toEqual({
        changed: 0,
        busy: 0,
        unreadable: ['planted'],
      });

      await add('a', { token: seal('a-fixture') });
      await add('b', { token: seal('b-fixture') });
      vi.stubEnv('INTEGRATION_SECRETS_KEYS', key(2));
      await expect(service.apply()).rejects.toThrow('need another key');
      await expect(service.rekey()).rejects.toThrow('need another key');
    });
  });

  it('--rekey moves sealed values to the first key, and only them', async () => {
    await add('a', {
      token: seal('a-fixture'),
      refreshToken: seal('r-fixture', 'refreshToken'),
      updatedAt: null,
    });
    await add('plain', {});
    vi.stubEnv('INTEGRATION_SECRETS_KEYS', `${key(2)},${key(1)}`);
    await add('new', { token: seal('new-fixture') });
    const before = await rows();

    await expect(service.rekey()).resolves.toEqual({
      changed: 1,
      busy: 0,
      unreadable: [],
    });

    const after = await rows();
    expect(after.new).toEqual(before.new);
    expect(after.plain).toEqual(before.plain);
    expect(after.a.updatedAt).toBeNull();
    // the old key can go
    vi.stubEnv('INTEGRATION_SECRETS_KEYS', key(2));
    expect(AuthService.openIntegration(after.a)).toMatchObject({
      token: 'a-fixture',
      refreshToken: 'r-fixture',
    });
    await expect(service.rekey()).resolves.toMatchObject({ changed: 0 });
  });

  it('--rekey keeps a one-time pair refreshed between the read and the write', async () => {
    await add('a', {
      refreshToken: seal('old-refresh-fixture', 'refreshToken'),
    });
    vi.stubEnv('INTEGRATION_SECRETS_KEYS', `${key(2)},${key(1)}`);
    const replace = repository.replaceSecrets.bind(repository);
    vi.spyOn(repository, 'replaceSecrets').mockImplementationOnce(
      async (...args) => {
        await prisma.integration.update({
          where: { id: 'a' },
          data: {
            token: seal('new-fixture'),
            refreshToken: seal('new-refresh-fixture', 'refreshToken'),
          },
        });
        return replace(...args);
      }
    );

    await expect(service.rekey()).resolves.toMatchObject({ busy: 0 });
    expect(AuthService.openIntegration((await rows()).a)).toMatchObject({
      token: 'new-fixture',
      refreshToken: 'new-refresh-fixture',
    });
  });

  describe('--errors', () => {
    const current = 'current-token-of-the-channel-fixture';
    const addFailed = async (error: string, body: string) => {
      const post = await prisma.post.create({
        data: {
          publishDate: new Date(),
          organizationId: org,
          integrationId: 'a',
          content: '',
          group: 'g',
          error,
          updatedAt,
        },
      });
      const saved = await prisma.errors.create({
        data: {
          message: error,
          platform: 'vk',
          organizationId: org,
          postId: post.id,
          body,
          updatedAt,
        },
      });
      return { post: post.id, error: saved.id };
    };
    const load = async (ids: { post: string; error: string }) => ({
      post: await prisma.post.findUniqueOrThrow({ where: { id: ids.post } }),
      error: await prisma.errors.findUniqueOrThrow({
        where: { id: ids.error },
      }),
    });

    beforeEach(async () => {
      await add('a', {
        token: seal(current),
        refreshToken: seal(
          `refresh-of-the-channel-fixture&&&&d`,
          'refreshToken'
        ),
      });
    });

    it('removes the channel, the named fields and the current tokens', async () => {
      const ids = await addFailed(
        JSON.stringify({
          cause: {
            type: 'bad_body',
            failure: {
              message: 'The platform refused the post',
              applicationFailureInfo: { type: 'bad_body', details: { a: 1 } },
            },
            details: [
              {
                json: JSON.stringify({ access_token: 'named-fixture' }),
                body: `text with ${current} and refresh-of-the-channel-fixture`,
              },
            ],
          },
        }),
        JSON.stringify([
          {
            id: 'post',
            content: 'The text',
            integration: { id: 'a', name: 'A', token: 'old-fixture' },
          },
        ])
      );
      await addFailed('Plain text error', 'not json token=form-fixture');
      const clean = await addFailed('Nothing here', '[{"id":"1"}]');
      const before = await load(clean);

      expect((await service.check()).errors).toEqual({ rows: 3, toClean: 2 });
      await expect(service.cleanErrors()).resolves.toEqual({
        errors: { changed: 2, busy: 0 },
        posts: { changed: 1, busy: 0 },
      });

      const { post, error } = await load(ids);
      expect(JSON.stringify([post, error])).not.toContain('-fixture');
      expect(JSON.parse(error.body)).toEqual([
        {
          id: 'post',
          content: 'The text',
          integration: { id: 'a', name: 'A' },
        },
      ]);
      expect(post.error).toContain('The platform refused the post');
      // the alerts report posts by updatedAt
      expect(post.updatedAt).toEqual(updatedAt);
      expect(error.updatedAt).toEqual(updatedAt);
      expect(await load(clean)).toEqual(before);

      const report = await service.check();
      expect(report.errors.toClean).toBe(0);
      expect(report.posts.toClean).toBe(0);
      await expect(service.cleanErrors()).resolves.toEqual({
        errors: { changed: 0, busy: 0 },
        posts: { changed: 0, busy: 0 },
      });
    });

    it('refuses a wrong key: the tokens would stay in the texts', async () => {
      await addFailed(`text with ${current}`, '[]');
      vi.stubEnv('INTEGRATION_SECRETS_KEYS', key(2));
      await expect(service.cleanErrors()).rejects.toThrow('need another key');
    });

    it('never overwrites an error saved in between', async () => {
      const ids = await addFailed('token=old-fixture', '[]');
      const replace = repository.replacePostError.bind(repository);
      vi.spyOn(repository, 'replacePostError').mockImplementationOnce(
        async (...args) => {
          await prisma.post.update({
            where: { id: ids.post },
            data: { error: 'A newer error' },
          });
          return replace(...args);
        }
      );

      await expect(service.cleanErrors()).resolves.toMatchObject({
        posts: { changed: 0, busy: 1 },
      });
      expect((await load(ids)).post.error).toBe('A newer error');
    });
  });
});
