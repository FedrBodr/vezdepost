import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { UsersController } from './users.controller';

vi.mock('@sentry/nestjs', () => ({ metrics: { count: vi.fn() } }));
vi.mock('@gitroom/nestjs-libraries/sentry/initialize.sentry', () => ({
  setSentryUserContext: vi.fn(),
}));
vi.mock('@gitroom/nestjs-libraries/chat/mastra.service', () => ({
  MastraService: class {},
}));

beforeEach(() => {
  vi.stubEnv('JWT_SECRET', 'test-secret');
});
afterEach(() => vi.unstubAllEnvs());

describe('UsersController switch', () => {
  const token = (id: string) => AuthChecker.signSessionJWT({ id });

  const expectAdmin = async (req: any, adminId: string) => {
    const switchUser = vi.fn(async () => ({ kept: {}, switched: {} }));
    const controller = Object.assign(Object.create(UsersController.prototype), {
      _userService: { switchUser },
      _paymentService: { syncCustomerEmailsAfterSwitch: vi.fn() },
    }) as UsersController;

    await controller.switchUser(
      { id: 'user-1', isSuperAdmin: true } as any,
      'user-2',
      req
    );
    expect(switchUser).toHaveBeenCalledWith('user-1', 'user-2', adminId);
  };

  it.each(['cookies', 'headers'])('takes the admin from %s', async (from) => {
    await expectAdmin(
      { cookies: {}, headers: {}, [from]: { auth: token('admin-1') } },
      'admin-1'
    );
  });

  it('reads the cookie before the header', async () => {
    await expectAdmin(
      {
        cookies: { auth: token('admin-1') },
        headers: { auth: token('admin-2') },
      },
      'admin-1'
    );
  });
});
