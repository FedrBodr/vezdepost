import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import dayjs from 'dayjs';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { AuthService } from '@gitroom/backend/services/auth/auth.service';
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

describe('UsersController join-org', () => {
  it.each(['true', ''])(
    'adds a signed-in person to any team that invites them, DISABLE_REGISTRATION="%s"',
    async (closed) => {
      vi.stubEnv('DISABLE_REGISTRATION', closed);
      const addUserToOrg = vi.fn(async () => ({ organizationId: 'org-2' }));
      const controller = Object.assign(
        Object.create(UsersController.prototype),
        {
          _authService: Object.create(AuthService.prototype),
          _orgService: { addUserToOrg },
        }
      ) as UsersController;
      const response: any = { json: vi.fn() };
      response.status = vi.fn(() => response);

      await controller.joinOrg(
        { id: 'user-1' } as any,
        AuthChecker.signPurposeJWT('team_invite', {
          email: '',
          role: 'USER',
          orgId: 'org-2',
          id: 'invite-1',
          timeLimit: dayjs().add(1, 'day').format('YYYY-MM-DD HH:mm:ss'),
        }),
        response
      );

      expect(addUserToOrg).toHaveBeenCalledWith(
        'user-1',
        'invite-1',
        'org-2',
        'USER'
      );
      expect(response.json).toHaveBeenCalledWith({ id: 'org-2' });
    }
  );
});
