import { describe, expect, it, vi } from 'vitest';
import { AuthController } from './auth.controller';

describe('AuthController can-register', () => {
  it('checks registration with the invite from the cookie', async () => {
    const invite = { id: 'invite-1', orgId: 'org-1' };
    const authService = {
      getOrgFromCookie: vi.fn((cookie?: string) => !!cookie && invite),
      canRegister: vi.fn(async (_provider: string, org: unknown) => !!org),
    };
    const controller = new AuthController(authService as any, {} as any);

    expect(
      await controller.canRegister({ cookies: { org: 'token' } } as any)
    ).toEqual({ register: true });
    expect(authService.getOrgFromCookie).toHaveBeenCalledWith('token');
    expect(authService.canRegister).toHaveBeenCalledWith('LOCAL', invite);

    expect(await controller.canRegister({ cookies: {} } as any)).toEqual({
      register: false,
    });
  });
});
