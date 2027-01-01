import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import dayjs from 'dayjs';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { CreateOrgUserDto } from '@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto';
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
    canUseInvite: vi.fn(async () => inviteUsable),
    createOrgAndUser: vi.fn(async () => ({
      id: 'org-2',
      users: [{ user: { id: 'user-2', email: 'new@example.test' } }],
    })),
    addUserToOrg: vi.fn(async () => ({ organizationId: 'org-1' })),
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

beforeEach(() => {
  vi.stubEnv('JWT_SECRET', 'test-secret');
  vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
  vi.stubEnv('DISALLOW_PLUS', '');
  vi.stubEnv('DISABLE_REGISTRATION', 'true');
});

afterEach(() => {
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
      expect(context.orgs.addUserToOrg).not.toHaveBeenCalled();
    };

    it('lets an invited person in and adds them to the team', async () => {
      const { register, orgs } = setup();
      const { addedOrg } = await register(invite(), { provider });

      expect(orgs.canUseInvite).toHaveBeenCalledWith('invite-1', 'org-1');
      expect(orgs.createOrgAndUser).toHaveBeenCalledTimes(1);
      expect(orgs.addUserToOrg).toHaveBeenCalledWith(
        'user-2',
        'invite-1',
        'org-1',
        'USER'
      );
      expect(addedOrg).toEqual({ organizationId: 'org-1' });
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
  it.each(['', 'false'])(
    'never looks at the invite when DISABLE_REGISTRATION is "%s"',
    async (value) => {
      vi.stubEnv('DISABLE_REGISTRATION', value);
      const { service, register, orgs } = setup({ inviteUsable: false });

      expect(await service.canRegister('LOCAL')).toBe(true);
      await register();
      await register(expired());
      await register(invite({ email: 'another@example.test' }));

      expect(orgs.createOrgAndUser).toHaveBeenCalledTimes(3);
      expect(orgs.canUseInvite).not.toHaveBeenCalled();
    }
  );
});
