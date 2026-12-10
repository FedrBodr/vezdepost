import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import {
  MODIFY_SUBSCRIPTION_PURPOSE,
  PublicController,
} from './public.controller';

vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
}));

const setup = () => {
  const subscriptions = {
    modifySubscriptionByOrg: vi.fn(async () => true),
  };
  const controller = new PublicController(
    {} as any,
    {} as any,
    {} as any,
    subscriptions as any,
    {} as any
  );
  return { controller, subscriptions };
};

const inviteLinkToken = async (body: Record<string, unknown>) => {
  const service = new OrganizationService({} as any, {
    sendEmail: vi.fn(async () => undefined),
  } as any);
  const { url } = await service.inviteTeamMember(
    { id: 'org-1', name: 'Team' } as any,
    { id: 'user-1', email: 'owner@example.test' } as any,
    body as any
  );
  return new URL(url).searchParams.get('org')!;
};

describe('PublicController.modifySubscription', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
    process.env.FRONTEND_URL = 'https://app.example.test';
  });

  it('applies a subscription change token', async () => {
    const { controller, subscriptions } = setup();
    const params = AuthService.signPurposeJWT(MODIFY_SUBSCRIPTION_PURPOSE, {
      orgId: 'org-1',
      billing: 'PRO',
    });

    expect(await controller.modifySubscription(params)).toEqual({
      success: true,
    });
    expect(subscriptions.modifySubscriptionByOrg).toHaveBeenCalledWith(
      'org-1',
      expect.any(Number),
      'PRO'
    );
  });

  it('ignores a team invite token', async () => {
    const { controller, subscriptions } = setup();
    const params = await inviteLinkToken({
      email: 'new@example.test',
      role: 'USER',
      sendEmail: false,
      billing: 'ULTIMATE',
    });

    expect(await controller.modifySubscription(params)).toEqual({
      success: false,
    });
    expect(subscriptions.modifySubscriptionByOrg).not.toHaveBeenCalled();
  });

  it('ignores tokens signed with the shared secret or for another purpose', async () => {
    const { controller, subscriptions } = setup();
    const tokens = [
      AuthService.signJWT({ orgId: 'org-1', billing: 'ULTIMATE' }),
      AuthService.signPurposeJWT('team_invite', {
        orgId: 'org-1',
        billing: 'ULTIMATE',
      }),
      AuthService.signSessionJWT({ id: 'user-1', orgId: 'org-1', billing: 'ULTIMATE' }),
      'garbage',
    ];
    for (const params of tokens) {
      expect(await controller.modifySubscription(params)).toEqual({
        success: false,
      });
    }
    expect(subscriptions.modifySubscriptionByOrg).not.toHaveBeenCalled();
  });
});
