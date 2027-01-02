import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { readLoginMethod } from '@gitroom/helpers/utils/last.login.method';
import { UsersRepository } from '@gitroom/nestjs-libraries/database/prisma/users/users.repository';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { LoginUserDto } from '@gitroom/nestjs-libraries/dtos/auth/login.user.dto';
import { AuthMiddleware } from './auth.middleware';
import { AuthService } from './auth.service';

vi.mock('@gitroom/nestjs-libraries/newsletter/newsletter.service', () => ({
  NewsletterService: { register: vi.fn(async () => undefined) },
}));
vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
}));
vi.mock('@gitroom/nestjs-libraries/sentry/initialize.sentry', () => ({
  setSentryUserContext: vi.fn(),
}));
vi.mock('@gitroom/nestjs-libraries/chat/mastra.service', () => ({
  MastraService: class {},
}));

type Row = Record<string, any>;

const NOW = new Date('2027-01-05T10:00:00.123Z');
const EARLIER = new Date('2027-01-04T09:00:00.456Z');
const EVEN_EARLIER = new Date('2027-01-03T08:00:00.789Z');

const account = (row: Row = {}): Row => ({
  id: 'user-1',
  email: 'user@example.test',
  providerName: 'LOCAL',
  providerId: '',
  password: AuthChecker.hashPassword('secret-1'),
  activated: true,
  deletedAt: null,
  sessionsValidAfter: null,
  ...row,
});

// The real services and repository over a table of users kept in memory.
const setup = (...rows: Row[]) => {
  const same = (stored: unknown, wanted: any) =>
    String(stored).toLowerCase() ===
    String(wanted?.equals ?? wanted).toLowerCase();
  const find = (where: Row) =>
    rows.find((row) =>
      Object.entries(where).every(([key, value]) => same(row[key], value))
    );
  const project = (row: Row, select?: Row): Row =>
    Object.fromEntries(
      Object.entries(row).filter(([key]) => !select || select[key])
    );
  const read = async ({ where, select }: Row) => {
    const row = find(where);
    return row ? project(row, select) : null;
  };
  const prisma = {
    model: {
      user: {
        findFirst: read,
        findMany: async (args: Row) => [await read(args)].filter(Boolean),
        findUnique: read,
        update: async ({ where, data, select }: Row) => {
          const row = find(where);
          if (!row) {
            throw new Error('Record to update not found');
          }
          return project(Object.assign(row, data), select);
        },
      },
      $transaction: (queries: Promise<unknown>[]) => Promise.all(queries),
    },
  } as any;
  const users = new UsersService(
    new UsersRepository(prisma, prisma),
    { getOrgsByUserId: async () => [] } as any,
    {} as any,
    { hasEmailProvider: () => false } as any,
    { revokeAllForUser: async () => undefined } as any,
    { deleteByUserId: async () => undefined } as any
  );
  const mails: string[] = [];
  const service = new AuthService(
    users,
    {} as any,
    {
      sendEmailSync: async (_to: string, _subject: string, html: string) =>
        mails.push(html),
    } as any,
    {
      getProvider: () => ({
        getToken: async () => 'provider-token',
        getUser: async () => ({ id: 'provider-1' }),
      }),
    } as any,
    {} as any
  );
  const mailedToken = (path: string) =>
    mails.at(-1)!.split(path)[1].split('"')[0];
  return { rows, users, service, mailedToken };
};

const signIn = (service: AuthService, password: string) =>
  service.routeAuth(
    'LOCAL',
    Object.assign(new LoginUserDto(), {
      provider: 'LOCAL',
      email: 'user@example.test',
      password,
    }),
    'ip',
    'ua'
  );

describe('the date the sign-in details of an account last changed', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
    process.env.FRONTEND_URL = 'https://app.example.test';
    delete process.env.DISALLOW_PLUS;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is optional, so the accounts that exist stay as they are', () => {
    const field = Prisma.dmmf.datamodel.models
      .find((model) => model.name === 'User')!
      .fields.find(({ name }) => name === 'sessionsValidAfter');
    expect(field).toMatchObject({
      type: 'DateTime',
      isRequired: false,
      hasDefaultValue: false,
    });
  });

  it('is saved together with a new password', async () => {
    const { rows, service, mailedToken } = setup(account());
    await service.forgot('user@example.test');
    const token = mailedToken('/auth/forgot/');
    expect(rows[0].sessionsValidAfter).toBeNull();

    expect(
      await service.forgotReturn({ token, password: 'secret-2' } as any)
    ).toEqual({ id: 'user-1' });
    expect(rows[0].sessionsValidAfter).toEqual(NOW);
    expect(AuthChecker.comparePassword('secret-2', rows[0].password)).toBe(
      true
    );
  });

  it('is in the session of the next sign-in, to the millisecond', async () => {
    const { service } = setup(account({ sessionsValidAfter: EARLIER }));
    const { jwt } = await signIn(service, 'secret-1');
    expect(AuthChecker.verifySessionJWT(jwt).sessionsValidAfter).toBe(
      EARLIER.toISOString()
    );
  });

  it('is in the session of a sign-in through a service', async () => {
    const { service } = setup(
      account({
        providerName: 'GOOGLE',
        providerId: 'provider-1',
        sessionsValidAfter: EARLIER,
      })
    );
    const { jwt } = await service.checkExists('GOOGLE', 'c', undefined, 's', 's');
    expect(AuthChecker.verifySessionJWT(jwt!).sessionsValidAfter).toBe(
      EARLIER.toISOString()
    );
  });

  it('is renewed for both accounts that trade their sign-in details', async () => {
    const { rows, users } = setup(
      account({ sessionsValidAfter: EARLIER }),
      account({
        id: 'user-2',
        email: 'other@example.test',
        sessionsValidAfter: EVEN_EARLIER,
      })
    );
    await users.switchUser('user-1', 'user-2', 'admin-1');
    expect(rows.map((row) => [row.email, row.sessionsValidAfter])).toEqual([
      ['other@example.test', NOW],
      ['user@example.test', NOW],
    ]);
  });

  it('is saved when the account is deleted', async () => {
    const { rows, users } = setup(account());
    await users.deleteAccount('user-1');
    expect(rows[0].deletedAt).toEqual(NOW);
    expect(rows[0].sessionsValidAfter).toEqual(NOW);
  });

  it('is in the session given by an activation link', async () => {
    const { rows, service, mailedToken } = setup(account({ activated: false }));
    await service.resendActivationEmail('user@example.test');
    const code = mailedToken('/auth/activate/');
    rows[0].sessionsValidAfter = EARLIER;

    const session = (await service.activate(code, '')) as string;
    expect(AuthChecker.verifySessionJWT(session)).toMatchObject({
      id: 'user-1',
      activated: true,
      sessionsValidAfter: EARLIER.toISOString(),
    });
    expect(AuthChecker.verifySessionJWT(session).password).toBeUndefined();
    expect(readLoginMethod(session)).toBe('LOCAL');
  });

  it('gives no session when the account is gone by the time it is activated', async () => {
    const { rows, users, service, mailedToken } = setup(
      account({ activated: false })
    );
    await service.resendActivationEmail('user@example.test');
    const code = mailedToken('/auth/activate/');
    const activateUser = users.activateUser.bind(users);
    vi.spyOn(users, 'activateUser').mockImplementation(async (id) => {
      const activated = await activateUser(id);
      rows[0].deletedAt = NOW;
      return activated;
    });

    expect(await service.activate(code, '')).toBe(false);
  });

  it('stays on the server: requests carry the user without it', async () => {
    const admin = account({
      id: 'admin-1',
      isSuperAdmin: true,
      sessionsValidAfter: EARLIER,
    });
    const { users } = setup(admin);
    const organization = {
      id: 'org-1',
      apiKey: 'key',
      users: [{ userId: 'user-2', disabled: false }],
    };
    const middleware = new AuthMiddleware(
      {
        getOrgsByUserId: async () => [organization],
        getUserOrg: async () => ({
          user: account({ id: 'user-2', sessionsValidAfter: EARLIER }),
          organization,
        }),
      } as any,
      users
    );
    for (const [impersonate, id] of [
      [undefined, 'admin-1'],
      ['member-1', 'user-2'],
    ]) {
      const req: any = {
        method: 'GET',
        headers: { auth: AuthChecker.signSessionJWT(admin), impersonate },
        cookies: {},
      };
      await middleware.use(req, {} as any, vi.fn());
      expect(req.user.id).toBe(id);
      expect(req.user).not.toHaveProperty('password');
      expect(req.user).not.toHaveProperty('sessionsValidAfter');
    }
  });
});
