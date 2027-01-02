import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { Prisma } from '@prisma/client';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { readLoginMethod } from '@gitroom/helpers/utils/last.login.method';
import { UsersRepository } from '@gitroom/nestjs-libraries/database/prisma/users/users.repository';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { LoginUserDto } from '@gitroom/nestjs-libraries/dtos/auth/login.user.dto';
import { HttpForbiddenException } from '@gitroom/nestjs-libraries/services/exception.filter';
import { AuthController } from '@gitroom/backend/api/routes/auth.controller';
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
  const same = (stored: any, wanted: any) =>
    stored instanceof Date || wanted instanceof Date
      ? stored?.getTime?.() === wanted?.getTime?.()
      : String(stored).toLowerCase() ===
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
        findUnique: read,
        update: async ({ where, data, select }: Row) => {
          const row = find(where);
          if (!row) {
            throw new Error('Record to update not found');
          }
          return project(Object.assign(row, data), select);
        },
        updateMany: async ({ where, data }: Row) => {
          const row = find(where);
          Object.assign(row ?? {}, data);
          return { count: row ? 1 : 0 };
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
    ).toBeTruthy();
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

// What the middleware answers to a request with this session.
const open = async (
  users: UsersService,
  token: string,
  { via = 'cookies', organizations = {} as Row, more = {} as Row } = {}
) => {
  const req: any = { method: 'GET', headers: {}, cookies: {} };
  Object.assign(req[via], { auth: token, ...more });
  const next = vi.fn();
  await new AuthMiddleware(
    {
      getOrgsByUserId: async () => [
        { id: 'org-1', apiKey: 'key', users: [{ disabled: false }] },
      ],
      ...organizations,
    } as any,
    users
  ).use(req, {} as any, next);
  return next.mock.calls.length === 1 ? (req.user.id as string) : undefined;
};
const refused = (request: Promise<unknown>) =>
  expect(request).rejects.toBeInstanceOf(HttpForbiddenException);

const sessionOf = ({ password, ...row }: Row) => AuthChecker.signSessionJWT(row);

const resetToken = async ({ service, mailedToken }: ReturnType<typeof setup>) => {
  await service.forgot('user@example.test');
  return mailedToken('/auth/forgot/');
};

describe('the session after the sign-in details change', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
    process.env.FRONTEND_URL = 'https://app.example.test';
    delete process.env.DISALLOW_PLUS;
    delete process.env.NOT_SECURED;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.NOT_SECURED;
  });

  const justBefore = new Date(EARLIER.getTime() - 1).toISOString();
  it.each<[string, Date | null, Row, boolean]>([
    ['never changed, session of an older version', null, {}, true],
    ['never changed, empty date', null, { sessionsValidAfter: null }, true],
    ['never changed, any date', null, { sessionsValidAfter: EARLIER }, true],
    ['changed, the same date', EARLIER, { sessionsValidAfter: EARLIER }, true],
    ['changed, session of an older version', EARLIER, {}, false],
    ['changed, empty date', EARLIER, { sessionsValidAfter: null }, false],
    ['changed, later date', EARLIER, { sessionsValidAfter: NOW }, false],
    ['changed, 1 ms before', EARLIER, { sessionsValidAfter: justBefore }, false],
    ['changed, not a date', EARLIER, { sessionsValidAfter: 'soon' }, false],
    ['changed, a number', EARLIER, { sessionsValidAfter: +EARLIER }, false],
  ])('%s', async (_name, sessionsValidAfter, claim, accepted) => {
    const { users } = setup(account({ sessionsValidAfter }));
    const token = AuthChecker.signSessionJWT({ id: 'user-1', ...claim });
    for (const via of ['cookies', 'headers']) {
      if (accepted) {
        expect(await open(users, token, { via })).toBe('user-1');
      } else {
        await refused(open(users, token, { via }));
      }
    }
  });

  it('opens only an activated account', async () => {
    const { rows, users } = setup(account({ activated: false }));
    await refused(open(users, sessionOf(rows[0])));
    rows[0].activated = true;
    expect(await open(users, sessionOf(rows[0]))).toBe('user-1');
  });

  it('is asked for again in other browsers after a new password', async () => {
    const all = setup(account());
    const before = (await signIn(all.service, 'secret-1')).jwt;
    expect(await open(all.users, before)).toBe('user-1');

    const token = await resetToken(all);
    await all.service.forgotReturn({ token, password: 'secret-2' } as any);

    await refused(open(all.users, before));
    const after = (await signIn(all.service, 'secret-2')).jwt;
    expect(await open(all.users, after)).toBe('user-1');
  });

  it('follows the password the sign-in was started with', async () => {
    const all = setup(account());
    const token = await resetToken(all);
    const read = all.users.getUserByEmail.bind(all.users);
    vi.spyOn(all.users, 'getUserByEmail').mockImplementationOnce(
      async (email) => {
        const user = await read(email);
        await all.service.forgotReturn({ token, password: 'secret-2' } as any);
        return user;
      }
    );
    const { jwt } = await signIn(all.service, 'secret-1');
    await refused(open(all.users, jwt));
  });

  it('a link sets a password once', async () => {
    const all = setup(account());
    const token = await resetToken(all);
    const answers = await Promise.all(
      ['secret-2', 'secret-3'].map((password) =>
        all.service.forgotReturn({ token, password } as any)
      )
    );
    expect(answers.filter(Boolean)).toHaveLength(1);
    const { password } = all.rows[0];

    vi.setSystemTime(NOW.getTime() + 60_000);
    expect(
      await all.service.forgotReturn({ token, password: 'secret-4' } as any)
    ).toBe(false);
    expect(all.rows[0].password).toBe(password);
    expect(all.rows[0].sessionsValidAfter).toEqual(NOW);
  });

  it('a newer link works after the password was changed before', async () => {
    const all = setup(account({ sessionsValidAfter: EARLIER }));
    const token = await resetToken(all);
    expect(
      await all.service.forgotReturn({ token, password: 'secret-2' } as any)
    ).toBeTruthy();
  });

  it('a link mailed by an older version works until the first change', async () => {
    const token = AuthChecker.signPurposeJWT(
      'password_reset',
      { id: 'user-1' },
      '20m'
    );
    for (const [sessionsValidAfter, works] of [
      [null, true],
      [EARLIER, false],
    ] as const) {
      const { service, rows } = setup(account({ sessionsValidAfter }));
      const { password } = rows[0];
      expect(
        !!(await service.forgotReturn({ token, password: 'secret-2' } as any))
      ).toBe(works);
      expect(rows[0].password !== password).toBe(works);
    }
  });

  it('a link does not touch a deleted account', async () => {
    const all = setup(account());
    const token = await resetToken(all);
    all.rows[0].deletedAt = NOW;
    expect(
      await all.service.forgotReturn({ token, password: 'secret-2' } as any)
    ).toBe(false);
    expect(all.rows[0].sessionsValidAfter).toBeNull();
  });

  it('ends for both accounts that trade their sign-in details', async () => {
    const rows = [
      account({ sessionsValidAfter: EARLIER }),
      account({ id: 'user-2', email: 'other@example.test' }),
    ];
    const sessions = rows.map(sessionOf);
    const { users } = setup(...rows);
    await users.switchUser('user-1', 'user-2', 'admin-1');
    for (const session of sessions) {
      await refused(open(users, session));
    }
  });

  it('does not come back with a restored account', async () => {
    const { rows, users } = setup(account());
    const session = sessionOf(rows[0]);
    await users.deleteAccount('user-1');
    await refused(open(users, session));
    rows[0].deletedAt = null;
    await refused(open(users, session));
  });

  it('given by an activation link works, even if activation renews the date', async () => {
    const { rows, users, service, mailedToken } = setup(
      account({ activated: false })
    );
    await service.resendActivationEmail('user@example.test');
    const activateUser = users.activateUser.bind(users);
    vi.spyOn(users, 'activateUser').mockImplementation(async (id) => {
      rows[0].sessionsValidAfter = NOW;
      return activateUser(id);
    });
    const session = await service.activate(mailedToken('/auth/activate/'), '');
    expect(await open(users, session as string)).toBe('user-1');
  });

  it('of an administrator depends on the administrator only', async () => {
    const member = account({ id: 'user-2', sessionsValidAfter: NOW });
    const organizations = {
      getUserOrg: async () => ({
        user: { ...member },
        organization: { id: 'org-2', users: [{ userId: 'user-2' }] },
      }),
    };
    const admin = account({ id: 'admin-1', isSuperAdmin: true });
    const { rows, users } = setup(admin, member);
    const options = { organizations, more: { impersonate: 'member-1' } };
    const session = sessionOf(admin);

    expect(await open(users, session, options)).toBe('user-2');
    rows[0].sessionsValidAfter = NOW;
    await refused(open(users, session, options));
  });

  describe('in the browser where the new password is set', () => {
    const submit = async (
      all: ReturnType<typeof setup>,
      request: { cookies?: Row; headers?: Row }
    ) => {
      const token = await resetToken(all);
      const res: any = { cookie: vi.fn(), header: vi.fn() };
      const answer = await new AuthController(
        all.service,
        {} as any
      ).forgotReturn(
        { cookies: {}, headers: {}, ...request } as any,
        { token, password: 'secret-2' } as any,
        res
      );
      return { answer, res };
    };
    const other = () => account({ id: 'user-2', email: 'other@example.test' });

    it('stays open for the same account', async () => {
      const all = setup(account());
      const before = sessionOf(all.rows[0]);
      const { answer, res } = await submit(all, { cookies: { auth: before } });

      expect(answer).toEqual({ reset: true, account: 'current' });
      expect(res.cookie).toHaveBeenCalledTimes(1);
      const [name, session, options] = res.cookie.mock.calls[0];
      expect(name).toBe('auth');
      expect(options).toMatchObject({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
      });
      expect(AuthChecker.verifySessionJWT(session).password).toBeUndefined();
      expect(await open(all.users, session)).toBe('user-1');
      await refused(open(all.users, before));
      expect(res.header).not.toHaveBeenCalled();
    });

    it('is also sent in a header on an installation without https', async () => {
      process.env.NOT_SECURED = 'true';
      const all = setup(account());
      const { answer, res } = await submit(all, {
        headers: { auth: sessionOf(all.rows[0]) },
      });
      expect(answer).toEqual({ reset: true, account: 'current' });
      expect(res.header).toHaveBeenCalledTimes(1);
      const [name, session] = res.header.mock.calls[0];
      expect(name).toBe('auth');
      expect(await open(all.users, session)).toBe('user-1');
    });

    it('of another account is left alone, the cookie goes first', async () => {
      const all = setup(account(), other());
      const { answer, res } = await submit(all, {
        cookies: { auth: sessionOf(all.rows[1]) },
        headers: { auth: sessionOf(all.rows[0]) },
      });
      expect(answer).toEqual({ reset: true, account: 'other' });
      expect(res.cookie).not.toHaveBeenCalled();
      expect(res.header).not.toHaveBeenCalled();
    });

    it.each<[string, (row: Row) => string]>([
      ['a wrong signature', () => 'not-a-session'],
      [
        'expired',
        (row) => {
          vi.setSystemTime(NOW.getTime() - 366 * 24 * 60 * 60 * 1000);
          const session = sessionOf(row);
          vi.setSystemTime(NOW);
          return session;
        },
      ],
      ['ended', (row) => sessionOf({ ...row, sessionsValidAfter: EARLIER })],
    ])('is cleared: %s', async (_name, token) => {
      const all = setup(account({ sessionsValidAfter: EVEN_EARLIER }));
      const { answer, res } = await submit(all, {
        cookies: { auth: token(all.rows[0]) },
      });
      expect(answer).toEqual({ reset: true });
      expect(res.cookie).toHaveBeenCalledTimes(1);
      expect(res.cookie).toHaveBeenCalledWith(
        'auth',
        '',
        expect.objectContaining({ expires: new Date(0), secure: true })
      );
      // this header would take the person away from the page
      expect(res.header).not.toHaveBeenCalled();
    });

    it('is not given to an account that is not activated', async () => {
      const all = setup(account({ activated: false }));
      const { answer, res } = await submit(all, {
        cookies: { auth: sessionOf(all.rows[0]) },
      });
      expect(answer).toEqual({ reset: true });
      expect(res.cookie.mock.calls.map(([, value]: any) => value)).toEqual(['']);
    });

    it('is not given when there was none', async () => {
      const { answer, res } = await submit(setup(account()), {});
      expect(answer).toEqual({ reset: true });
      expect(res.cookie).not.toHaveBeenCalled();
    });

    it('stays as it was when the link is refused', async () => {
      const all = setup(account());
      const res: any = { cookie: vi.fn(), header: vi.fn() };
      const session = sessionOf(all.rows[0]);
      expect(
        await new AuthController(all.service, {} as any).forgotReturn(
          { cookies: { auth: session }, headers: {} } as any,
          { token: 'not-a-link', password: 'secret-2' } as any,
          res
        )
      ).toEqual({ reset: false });
      expect(res.cookie).not.toHaveBeenCalled();
      expect(await open(all.users, session)).toBe('user-1');
    });
  });
});

it('sessions are read in one place, UsersService.getUserBySession', () => {
  const files = ['apps', 'libraries'].flatMap((folder) =>
    readdirSync(folder)
      .filter((name) => !name.startsWith('.'))
      .flatMap((name) => {
        try {
          return readdirSync(join(folder, name, 'src'), { recursive: true })
            .map((file) => join(folder, name, 'src', String(file)))
            .filter((file) => /\.tsx?$/.test(file) && !/\.spec\./.test(file));
        } catch {
          return []; // not a package with sources
        }
      })
  );
  expect(files.length).toBeGreaterThan(500);
  expect(
    files.filter((file) =>
      readFileSync(file, 'utf8').includes('verifySessionJWT(')
    )
  ).toEqual([
    // the id of a request AuthMiddleware has already let through
    'apps/backend/src/api/routes/users.controller.ts',
    'libraries/helpers/src/auth/auth.service.ts',
    'libraries/nestjs-libraries/src/database/prisma/users/users.service.ts',
  ]);
});
