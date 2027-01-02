import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import {
  OrganizationService,
  TEAM_INVITE_PURPOSE,
} from './organization.service';

const org = { id: 'org-1', name: 'Team' } as any;
const user = { id: 'user-1', name: 'Owner', email: 'owner@example.test' } as any;

const inviteToken = async (body: Record<string, unknown>) => {
  const service = new OrganizationService({} as any, {
    sendEmail: vi.fn(async () => undefined),
  } as any);
  const { url } = await service.inviteTeamMember(org, user, body as any);
  return new URL(url).searchParams.get('org')!;
};

describe('OrganizationService.inviteTeamMember', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
    process.env.FRONTEND_URL = 'https://app.example.test';
  });

  it('puts only the invite fields into the link token', async () => {
    const token = await inviteToken({
      email: 'new@example.test',
      role: 'USER',
      sendEmail: true,
      billing: 'ULTIMATE',
      orgId: 'other-org',
    });

    const payload = AuthService.verifyPurposeJWT<Record<string, unknown>>(
      TEAM_INVITE_PURPOSE,
      token
    );
    expect(Object.keys(payload).sort()).toEqual(
      [
        'email',
        'iat',
        'id',
        'invitedBy',
        'orgId',
        'purpose',
        'role',
        'timeLimit',
      ].sort()
    );
    expect(payload).toMatchObject({
      email: 'new@example.test',
      role: 'USER',
      orgId: 'org-1',
      invitedBy: 'user-1',
    });
    expect(payload.id).toMatch(/^[A-Za-z0-9]{20}$/);
  });

  it('names an address only in a link that goes there by email', async () => {
    const token = await inviteToken({
      email: 'typed@example.test',
      role: 'USER',
      sendEmail: false,
    });
    expect(
      AuthService.verifyPurposeJWT<{ email: string }>(
        TEAM_INVITE_PURPOSE,
        token
      ).email
    ).toBe('');
  });

  it('is not signed with the shared secret', async () => {
    const token = await inviteToken({
      email: 'new@example.test',
      role: 'ADMIN',
      sendEmail: false,
    });
    expect(() => AuthService.verifyJWT(token)).toThrow();
  });
});
