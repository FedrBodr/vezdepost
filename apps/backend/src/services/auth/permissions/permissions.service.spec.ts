import { Reflector } from '@nestjs/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_POLICIES_KEY } from './permissions.ability';
import { AuthorizationActions, Sections } from './permission.exception.class';
import { PoliciesGuard } from './permissions.guard';
import { PermissionsService } from './permissions.service';
import { HttpForbiddenException } from '@gitroom/nestjs-libraries/services/exception.filter';
import { SettingsController } from '@gitroom/backend/api/routes/settings.controller';
import { UsersController } from '@gitroom/backend/api/routes/users.controller';
import { OAuthAppController } from '@gitroom/backend/api/routes/oauth-app.controller';

vi.mock('@sentry/nestjs', () => ({ metrics: { count: vi.fn() } }));
vi.mock('@gitroom/nestjs-libraries/sentry/initialize.sentry', () => ({
  setSentryUserContext: vi.fn(),
}));
vi.mock('@gitroom/nestjs-libraries/chat/mastra.service', () => ({
  MastraService: class {},
}));

type Role = 'USER' | 'ADMIN' | 'SUPERADMIN';

const service = new PermissionsService(
  {
    getSubscriptionByOrganizationId: async () => ({
      subscriptionTier: 'TEAM',
    }),
  } as any,
  {} as any,
  {} as any,
  {} as any
);

const allowed = async (role: Role, section: Sections) =>
  (
    await service.check('org-1', new Date(), role, [
      [AuthorizationActions.Create, section],
    ])
  ).can(AuthorizationActions.Create, section);

const request = (role: Role, ...sections: Sections[]) => {
  const handler = () => undefined;
  Reflect.defineMetadata(
    CHECK_POLICIES_KEY,
    sections.map((section) => [AuthorizationActions.Create, section]),
    handler
  );
  return new PoliciesGuard(new Reflector(), service).canActivate({
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => ({
        path: '/settings/team',
        query: {},
        org: { id: 'org-1', createdAt: new Date(), users: [{ role }] },
      }),
    }),
  } as any);
};

beforeEach(() => {
  vi.stubEnv('BILLING_PROVIDER', '');
  vi.stubEnv('STRIPE_PUBLISHABLE_KEY', '');
  vi.stubEnv('STRIPE_SECRET_KEY', '');
});
afterEach(() => vi.unstubAllEnvs());

describe.each(['', 'false', 'true'])(
  'without billing, DISABLE_REGISTRATION="%s"',
  (closed) => {
    beforeEach(() => {
      vi.stubEnv('DISABLE_REGISTRATION', closed);
    });

    it('refuses admin actions to a member', async () => {
      expect(await allowed('USER', Sections.ADMIN)).toBe(false);
      const refusal = await request(
        'USER',
        Sections.TEAM_MEMBERS,
        Sections.ADMIN
      ).catch((error) => error);
      expect(refusal.getStatus()).toBe(403);
      // that one would also sign the person out
      expect(refusal).not.toBeInstanceOf(HttpForbiddenException);
    });

    it.each<Role>(['ADMIN', 'SUPERADMIN'])(
      'opens every section to %s',
      async (role) => {
        for (const section of Object.values(Sections)) {
          expect(await allowed(role, section), section).toBe(true);
          expect(await request(role, section), section).toBe(true);
        }
      }
    );

    it.each(Object.values(Sections).filter((s) => s !== Sections.ADMIN))(
      'does not limit a member in %s',
      async (section) => {
        expect(await allowed('USER', section)).toBe(true);
        expect(await request('USER', section)).toBe(true);
      }
    );
  }
);

describe('admin actions', () => {
  it.each([
    [SettingsController, 'getTeam'],
    [SettingsController, 'inviteTeamMember'],
    [SettingsController, 'deleteTeamMember'],
    [SettingsController, 'updateShortlinkPreference'],
    [UsersController, 'rotateApiKey'],
    [OAuthAppController, 'getApp'],
    [OAuthAppController, 'createApp'],
    [OAuthAppController, 'updateApp'],
    [OAuthAppController, 'deleteApp'],
    [OAuthAppController, 'rotateSecret'],
  ])('%o %s asks for the admin section', (controller, method) => {
    expect(
      Reflect.getMetadata(
        CHECK_POLICIES_KEY,
        (controller.prototype as any)[method]
      )
    ).toContainEqual([AuthorizationActions.Create, Sections.ADMIN]);
  });
});

describe('with billing', () => {
  it('keeps its own rules', async () => {
    vi.stubEnv('STRIPE_PUBLISHABLE_KEY', 'pk');

    expect(await allowed('USER', Sections.ADMIN)).toBe(false);
    expect(await allowed('ADMIN', Sections.ADMIN)).toBe(true);
    await expect(request('USER', Sections.ADMIN)).rejects.toMatchObject({
      status: 402,
    });
  });
});
