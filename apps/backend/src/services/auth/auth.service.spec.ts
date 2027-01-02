import { beforeEach, describe, expect, it, vi } from 'vitest';
import dayjs from 'dayjs';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { CreateOrgUserDto } from '@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto';
import { LoginUserDto } from '@gitroom/nestjs-libraries/dtos/auth/login.user.dto';
import { AuthService } from './auth.service';

vi.mock('@gitroom/nestjs-libraries/newsletter/newsletter.service', () => ({
  NewsletterService: { register: vi.fn(async () => undefined) },
}));

const dbUser = () => ({
  id: 'user-1',
  email: 'user@example.test',
  providerName: 'LOCAL',
  activated: true,
  password: AuthChecker.hashPassword('secret-1'),
});

const setup = ({ activationRequired = false, user = dbUser() as any } = {}) => {
  const users = {
    getUserByEmail: vi.fn(async () => user),
    getUserById: vi.fn(async () => user),
    activateUser: vi.fn(async () => undefined),
    updatePassword: vi.fn(async () => true),
  };
  const orgs = {
    createOrgAndUser: vi.fn(async () => ({
      id: 'org-1',
      users: [{ user: { ...dbUser(), id: 'user-2', activated: !activationRequired } }],
    })),
    addUserToOrg: vi.fn(),
  };
  const email = {
    activationRequired: vi.fn(() => activationRequired),
    sendEmailSync: vi.fn(async (..._args: unknown[]) => undefined),
  };
  const onboarding = { startForNewUser: vi.fn(async () => undefined) };
  const service = new AuthService(
    users as any,
    orgs as any,
    email as any,
    {} as any,
    onboarding as any
  );
  const linkToken = (marker: string) => {
    const html = email.sendEmailSync.mock.calls.at(-1)![2] as string;
    return html.split(marker)[1].split('"')[0];
  };
  return { service, users, email, linkToken };
};

describe('AuthService tokens', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
    process.env.FRONTEND_URL = 'https://app.example.test';
    delete process.env.DISALLOW_PLUS;
  });

  it('login issues a session token the session check accepts', async () => {
    const { service } = setup();
    const body = Object.assign(new LoginUserDto(), {
      provider: 'LOCAL',
      email: 'user@example.test',
      password: 'secret-1',
    });
    const { jwt } = await service.routeAuth('LOCAL', body, 'ip', 'ua');
    const payload = AuthChecker.verifySessionJWT(jwt);
    expect(payload.id).toBe('user-1');
    expect(payload.password).toBeUndefined();
    expect(typeof payload.exp).toBe('number');
  });

  it('registration issues a session token', async () => {
    const { service } = setup({ user: null });
    const body = Object.assign(new CreateOrgUserDto(), {
      provider: 'LOCAL',
      email: 'new@example.test',
      password: 'secret-1',
      company: 'Co',
    });
    const { jwt } = await service.routeAuth('LOCAL', body, 'ip', 'ua');
    expect(AuthChecker.verifySessionJWT(jwt).id).toBe('user-2');
  });

  it('password reset link works once mailed, but never as a session', async () => {
    const { service, users, linkToken } = setup();
    await service.forgot('user@example.test');
    const token = linkToken('/auth/forgot/');

    expect(() => AuthChecker.verifySessionJWT(token)).toThrow();
    expect(
      await service.forgotReturn({ token, password: 'new-pass' } as any)
    ).toBeTruthy();
    expect(users.updatePassword).toHaveBeenCalledWith(
      'user-1',
      'new-pass',
      null
    );
  });

  it('password reset rejects session, unsubscribe and expired tokens', async () => {
    const { service, users } = setup();
    const session = AuthChecker.signSessionJWT(dbUser());
    const expired = AuthChecker.signPurposeJWT(
      'password_reset',
      { id: 'user-1' },
      -10
    );
    for (const token of [session, expired, 'garbage']) {
      expect(
        await service.forgotReturn({ token, password: 'x' } as any)
      ).toBe(false);
    }
    expect(users.updatePassword).not.toHaveBeenCalled();
  });

  it('activation link activates the account and only then gives a session', async () => {
    const { service, users, linkToken } = setup({
      activationRequired: true,
      user: { ...dbUser(), activated: false },
    });
    await service.resendActivationEmail('user@example.test');
    const code = linkToken('/auth/activate/');

    expect(() => AuthChecker.verifySessionJWT(code)).toThrow();
    const session = await service.activate(code, '');
    expect(users.activateUser).toHaveBeenCalledWith('user-1');
    expect(AuthChecker.verifySessionJWT(session as string).id).toBe('user-1');
  });

  it('an activation link sent before the change still activates', async () => {
    const { service, users } = setup({
      user: { ...dbUser(), activated: false },
    });
    const { password, ...row } = { ...dbUser(), activated: false };
    const legacy = AuthChecker.signJWT(row);

    const session = await service.activate(legacy, '');
    expect(users.activateUser).toHaveBeenCalledWith('user-1');
    expect(AuthChecker.verifySessionJWT(session as string).id).toBe('user-1');
  });

  it('activation ignores other legacy JWTs', async () => {
    const { service, users } = setup({
      user: { ...dbUser(), activated: false },
    });
    const invite = AuthChecker.signJWT({
      email: 'user@example.test',
      orgId: 'org-1',
      id: 'invite-1',
    });
    expect(await service.activate(invite, '')).toBe(false);
    expect(users.activateUser).not.toHaveBeenCalled();
  });

  it('accepts a team invite link and keeps only its invite fields', () => {
    const { service } = setup();
    const token = AuthChecker.signPurposeJWT('team_invite', {
      email: 'new@example.test',
      role: 'ADMIN',
      orgId: 'org-1',
      id: 'invite-1',
      timeLimit: dayjs().add(2, 'day').format('YYYY-MM-DD HH:mm:ss'),
    });
    expect(service.getOrgFromCookie(token)).toEqual({
      email: 'new@example.test',
      role: 'ADMIN',
      orgId: 'org-1',
      id: 'invite-1',
    });
  });

  it('an invite link sent before the change still works until it expires', () => {
    const { service } = setup();
    const invite = (timeLimit: string) =>
      AuthChecker.signJWT({
        email: 'new@example.test',
        role: 'USER',
        sendEmail: true,
        orgId: 'org-1',
        id: 'invite-1',
        timeLimit,
      });
    expect(
      service.getOrgFromCookie(
        invite(dayjs().add(1, 'day').format('YYYY-MM-DD HH:mm:ss'))
      )
    ).toMatchObject({ orgId: 'org-1', id: 'invite-1', role: 'USER' });
    expect(
      service.getOrgFromCookie(
        invite(dayjs().subtract(1, 'minute').format('YYYY-MM-DD HH:mm:ss'))
      )
    ).toBe(false);
  });

  it('rejects tokens that are not team invites', () => {
    const { service } = setup();
    const future = dayjs().add(1, 'day').format('YYYY-MM-DD HH:mm:ss');
    const tokens = [
      // no expiry
      AuthChecker.signJWT({ orgId: 'org-1', id: 'invite-1', role: 'ADMIN' }),
      // unknown role
      AuthChecker.signJWT({
        orgId: 'org-1',
        id: 'invite-1',
        role: 'SUPERADMIN',
        timeLimit: future,
      }),
      AuthChecker.signPurposeJWT('modify_subscription', {
        orgId: 'org-1',
        id: 'invite-1',
        role: 'ADMIN',
        timeLimit: future,
      }),
      AuthChecker.signSessionJWT({
        orgId: 'org-1',
        id: 'invite-1',
        role: 'ADMIN',
        timeLimit: future,
      }),
      'garbage',
    ];
    for (const token of tokens) {
      expect(service.getOrgFromCookie(token)).toBe(false);
    }
  });
});
