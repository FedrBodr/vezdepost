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
    updatePassword: vi.fn(async () => ({ id: 'user-1' })),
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
    ).toEqual({ id: 'user-1' });
    expect(users.updatePassword).toHaveBeenCalledWith('user-1', 'new-pass');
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

  it('activation signs the session from the stored account', async () => {
    const { service, users } = setup({
      user: { ...dbUser(), activated: false },
    });
    users.getUserById.mockResolvedValue({ ...dbUser(), name: 'Stored' });
    const code = AuthChecker.signPurposeJWT('activate', {
      id: 'user-1',
      email: 'user@example.test',
    });

    const session = await service.activate(code, '');
    expect(AuthChecker.verifySessionJWT(session as string)).toMatchObject({
      id: 'user-1',
      name: 'Stored',
      activated: true,
    });
  });

  it('activation accepts only an activation link', async () => {
    const { service, users } = setup({
      user: { ...dbUser(), activated: false },
    });
    const { password, ...row } = { ...dbUser(), activated: false };
    const tokens = [
      AuthChecker.signJWT(row),
      AuthChecker.signJWT({ ...row, purpose: 'activate' }),
      AuthChecker.signPurposeJWT('team_invite', row),
      AuthChecker.signSessionJWT(row),
      'garbage',
    ];
    for (const token of tokens) {
      expect(await service.activate(token, '')).toBe(false);
    }
    expect(users.activateUser).not.toHaveBeenCalled();
  });

  it.each([
    ['another account has the email', { ...dbUser(), id: 'user-9', activated: false }],
    ['nobody has the email', null],
    ['the account is already active', dbUser()],
  ])('activation is refused when %s', async (_name, user) => {
    const { service, users } = setup({ user });
    const code = AuthChecker.signPurposeJWT('activate', {
      id: 'user-1',
      email: 'user@example.test',
    });
    expect(await service.activate(code, '')).toBe(false);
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

  it('rejects an expired team invite link', () => {
    const { service } = setup();
    const token = AuthChecker.signPurposeJWT('team_invite', {
      role: 'USER',
      orgId: 'org-1',
      id: 'invite-1',
      timeLimit: dayjs().subtract(1, 'minute').format('YYYY-MM-DD HH:mm:ss'),
    });
    expect(service.getOrgFromCookie(token)).toBe(false);
  });

  it('rejects tokens that are not team invites', () => {
    const { service } = setup();
    const future = dayjs().add(1, 'day').format('YYYY-MM-DD HH:mm:ss');
    const tokens = [
      AuthChecker.signJWT({
        orgId: 'org-1',
        id: 'invite-1',
        role: 'ADMIN',
        timeLimit: future,
      }),
      // no expiry
      AuthChecker.signPurposeJWT('team_invite', {
        orgId: 'org-1',
        id: 'invite-1',
        role: 'ADMIN',
      }),
      // unknown role
      AuthChecker.signPurposeJWT('team_invite', {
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
