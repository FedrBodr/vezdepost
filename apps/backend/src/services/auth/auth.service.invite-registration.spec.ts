import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import dayjs from 'dayjs';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { CreateOrgUserDto } from '@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { AuthService } from './auth.service';

vi.mock('@gitroom/nestjs-libraries/newsletter/newsletter.service', () => ({
  NewsletterService: { register: vi.fn(async () => undefined) },
}));

const setup = ({
  organizations = 1,
  inviteUsable = true,
  providerEmail = 'new@example.test',
} = {}) => {
  const users = {
    getUserByEmail: vi.fn(async (): Promise<unknown> => null),
    getUserByProvider: vi.fn(async (): Promise<unknown> => null),
  };
  const orgs = {
    getCount: vi.fn(async () => organizations),
    canInviteNewUser: vi.fn(
      async (_id: string, orgId: string) => inviteUsable && orgId === 'org-1'
    ),
    createOrgAndUser: vi.fn(async () => ({
      id: 'org-2',
      users: [{ user: { id: 'user-2', email: 'new@example.test' } }],
    })),
    joinByInvite: vi.fn(),
  };
  const service = new AuthService(
    users as any,
    orgs as any,
    { activationRequired: () => false } as any,
    {
      getProvider: () => ({
        getUser: async () => ({ id: 'provider-1', email: providerEmail }),
      }),
    } as any,
    { startForNewUser: vi.fn(async () => undefined) } as any
  );
  const register = (
    cookie?: string,
    { provider = 'LOCAL', email = 'new@example.test' } = {}
  ) =>
    service.routeAuth(
      provider as any,
      Object.assign(new CreateOrgUserDto(), {
        provider,
        email,
        password: 'secret-1',
        company: 'Co',
        providerToken: 'token',
      }),
      'ip',
      'ua',
      service.getOrgFromCookie(cookie)
    );
  return { service, users, orgs, register };
};

const invite = (fields: Record<string, unknown> = {}) =>
  AuthChecker.signPurposeJWT('team_invite', {
    email: 'new@example.test',
    role: 'USER',
    orgId: 'org-1',
    id: 'invite-1',
    timeLimit: dayjs().add(2, 'day').format('YYYY-MM-DD HH:mm:ss'),
    ...fields,
  });

const expired = () =>
  invite({
    timeLimit: dayjs().subtract(1, 'minute').format('YYYY-MM-DD HH:mm:ss'),
  });

const fromAnotherServer = () => {
  process.env.JWT_SECRET = 'another-secret';
  const token = invite();
  process.env.JWT_SECRET = 'test-secret';
  return token;
};

beforeEach(async () => {
  await ioRedis.del('invite-registration:invite-1');
  vi.stubEnv('JWT_SECRET', 'test-secret');
  vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
  vi.stubEnv('DISALLOW_PLUS', '');
  vi.stubEnv('DISABLE_REGISTRATION', 'true');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe.each(['LOCAL', 'GOOGLE'])(
  'closed registration through %s',
  (provider) => {
    const refused = async (
      context: ReturnType<typeof setup>,
      cookie?: string,
      email?: string
    ) => {
      await expect(
        context.register(cookie, { provider, ...(email ? { email } : {}) })
      ).rejects.toThrow('Registration is disabled');
      expect(context.orgs.createOrgAndUser).not.toHaveBeenCalled();
      expect(context.orgs.joinByInvite).not.toHaveBeenCalled();
    };

    it('lets an invited person in, the team waits for their answer', async () => {
      const { register, orgs } = setup();
      const result = await register(invite(), { provider });

      expect(orgs.canInviteNewUser).toHaveBeenCalledWith('invite-1', 'org-1');
      expect(orgs.createOrgAndUser).toHaveBeenCalledTimes(1);
      expect(orgs.joinByInvite).not.toHaveBeenCalled();
      expect(Object.keys(result)).toEqual(['jwt']);
    });

    it('accepts an invite link made without an email', async () => {
      const { register, orgs } = setup();
      await register(invite({ email: '' }), { provider });
      expect(orgs.createOrgAndUser).toHaveBeenCalledTimes(1);
    });

    it('refuses without an invite', () => refused(setup()));

    it('refuses an expired invite', () => refused(setup(), expired()));

    it('refuses an invite signed by another installation', () =>
      refused(setup(), fromAnotherServer()));

    it('refuses an invite sent to another email', () =>
      refused(
        setup({ providerEmail: 'stranger@example.test' }),
        invite(),
        'stranger@example.test'
      ));

    it('refuses an invite of an organization that may not invite new people', () =>
      refused(setup(), invite({ orgId: 'personal-org' })));

    it('refuses an invite that is already used or whose team is gone', () =>
      refused(setup({ inviteUsable: false }), invite()));

    it('still lets the first account be created', async () => {
      const { register, orgs } = setup({ organizations: 0 });
      await register(undefined, { provider });
      expect(orgs.createOrgAndUser).toHaveBeenCalledTimes(1);
    });
  }
);

describe('closed registration', () => {
  it('signs in a person who has an account, the team waits for their answer', async () => {
    const { register, users, orgs } = setup();
    users.getUserByProvider.mockResolvedValue({ id: 'user-1' });
    await register(invite({ orgId: 'personal-org' }), { provider: 'GOOGLE' });

    expect(orgs.createOrgAndUser).not.toHaveBeenCalled();
    expect(orgs.joinByInvite).not.toHaveBeenCalled();
  });

  it('creates one account when an invite is used by two people at once', async () => {
    const { register, orgs } = setup();
    const link = invite({ email: '' });
    const results = await Promise.allSettled([
      register(link, { email: 'first@example.test' }),
      register(link, { email: 'second@example.test' }),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(orgs.createOrgAndUser).toHaveBeenCalledTimes(1);
  });

  it('remembers whose account the invite opened', async () => {
    const { register } = setup();
    await register(invite());
    expect(await ioRedis.get('invite-registration:invite-1')).toBe('user-2');
  });

  it('creates the account even when that cannot be remembered', async () => {
    const { register } = setup();
    vi.spyOn(ioRedis, 'set')
      .mockResolvedValueOnce('OK')
      .mockRejectedValueOnce(new Error('redis is down'));
    await expect(register(invite())).resolves.toHaveProperty('jwt');
  });

  it('does not wait for that to be remembered', async () => {
    const { register } = setup();
    vi.spyOn(ioRedis, 'set')
      .mockResolvedValueOnce('OK')
      .mockReturnValueOnce(new Promise(() => undefined));
    await expect(register(invite())).resolves.toHaveProperty('jwt');
  }, 1000);

  it('keeps an invite that opened registration once from opening it again', async () => {
    const { register, orgs } = setup();
    const link = invite({ email: '' });
    await register(link);
    await expect(
      register(link, { email: 'second@example.test' })
    ).rejects.toThrow('Registration is disabled');
    expect(orgs.createOrgAndUser).toHaveBeenCalledTimes(1);
  });

  it('leaves the invite usable when the account was not created', async () => {
    const { register, orgs } = setup();
    orgs.createOrgAndUser.mockRejectedValueOnce(
      Object.assign(new Error('email is taken'), { code: 'P2002' })
    );
    await expect(register(invite())).rejects.toThrow('email is taken');
    await expect(register(invite())).resolves.toHaveProperty('jwt');
  });

  it('spends the invite when it is unknown whether the account was created', async () => {
    const { register, orgs } = setup();
    orgs.createOrgAndUser.mockRejectedValueOnce(new Error('connection lost'));
    await expect(register(invite())).rejects.toThrow('connection lost');
    await expect(register(invite())).rejects.toThrow(
      'Registration is disabled'
    );
    expect(orgs.createOrgAndUser).toHaveBeenCalledTimes(1);
  });

  it('leaves the invite usable after another person was refused', async () => {
    const { register, orgs } = setup();
    await expect(
      register(invite(), { email: 'stranger@example.test' })
    ).rejects.toThrow('Registration is disabled');
    await register(invite());
    expect(orgs.createOrgAndUser).toHaveBeenCalledTimes(1);
  });

  it('creates no account when the invite cannot be claimed', async () => {
    const { register, orgs } = setup();
    vi.spyOn(ioRedis, 'set').mockRejectedValueOnce(
      new Error('redis is down')
    );
    await expect(register(invite())).rejects.toThrow('redis is down');
    expect(orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it.each([[{ a: 1 }], [['new@example.test']], [0], [false]])(
    'refuses an invite whose email is not a text: %j',
    async (email) => {
      const { register, orgs } = setup();
      await expect(register(invite({ email }))).rejects.toThrow(
        'Registration is disabled'
      );
      expect(orgs.createOrgAndUser).not.toHaveBeenCalled();
    }
  );

  it('reports why the account was not created even when the invite cannot be released', async () => {
    const { register, orgs } = setup();
    orgs.createOrgAndUser.mockRejectedValueOnce(
      Object.assign(new Error('email is taken'), { code: 'P2002' })
    );
    vi.spyOn(ioRedis, 'del').mockRejectedValueOnce(new Error('redis is down'));
    await expect(register(invite())).rejects.toThrow('email is taken');
  });

  it('compares the invited email without case', async () => {
    const { register, orgs } = setup();
    await register(invite({ email: 'New@Example.test' }));
    expect(orgs.createOrgAndUser).toHaveBeenCalledTimes(1);
  });

  it('refuses a service that gives no email when the invite names one', async () => {
    const { register, orgs } = setup({ providerEmail: '' });
    await expect(register(invite(), { provider: 'GOOGLE' })).rejects.toThrow(
      'Registration is disabled'
    );
    expect(orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it('tells the sign-up page whether the invite opens it', async () => {
    const { service } = setup();
    const can = (cookie?: string) =>
      service.canRegister('LOCAL', service.getOrgFromCookie(cookie));

    expect(await can(invite())).toBe(true);
    expect(await can()).toBe(false);
    expect(await can(expired())).toBe(false);
    expect(await can(fromAnotherServer())).toBe(false);
    expect(
      await setup({ inviteUsable: false }).service.canRegister(
        'LOCAL',
        service.getOrgFromCookie(invite())
      )
    ).toBe(false);
  });
});

describe('open registration', () => {
  it.each([
    ['', 'LOCAL'],
    ['false', 'LOCAL'],
    ['', 'GOOGLE'],
  ])(
    'never looks at the invite when DISABLE_REGISTRATION is "%s" (%s)',
    async (value, provider) => {
      vi.stubEnv('DISABLE_REGISTRATION', value);
      const { service, register, orgs } = setup({ inviteUsable: false });
      const set = vi.spyOn(ioRedis, 'set');

      expect(await service.canRegister(provider)).toBe(true);
      await register(undefined, { provider });
      await register(expired(), { provider });
      await register(invite({ email: 'another@example.test' }), { provider });
      await register(invite({ email: 'another@example.test' }), { provider });

      expect(orgs.createOrgAndUser).toHaveBeenCalledTimes(4);
      expect(orgs.createOrgAndUser).toHaveBeenLastCalledWith(
        expect.objectContaining({ provider, email: 'new@example.test' }),
        'ip',
        'ua',
        undefined
      );
      expect(orgs.canInviteNewUser).not.toHaveBeenCalled();
      expect(orgs.joinByInvite).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
      }
  );
});
