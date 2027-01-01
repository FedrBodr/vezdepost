import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrganizationRepository } from './organization.repository';

const setup = ({
  usedBy = null as unknown,
  org = { id: 'org-1', subscription: null } as unknown,
} = {}) => {
  const user = {
    findFirst: vi.fn(async () => usedBy),
    update: vi.fn(async () => ({})),
  };
  const organization = { findFirst: vi.fn(async () => org) };
  const userOrganization = {
    create: vi.fn(async () => ({ organizationId: 'org-1' })),
  };
  const repository = new OrganizationRepository(
    { model: { organization } } as any,
    { model: { userOrganization } } as any,
    { model: { user } } as any
  );
  return { repository, user, organization, userOrganization };
};

afterEach(() => vi.unstubAllEnvs());

describe('OrganizationRepository invites', () => {
  it('lets an unused invite of an existing team be used', async () => {
    const { repository, user, organization } = setup();
    expect(await repository.canUseInvite('invite-1', 'org-1')).toBe(true);
    expect(user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { inviteId: 'invite-1' } })
    );
    expect(organization.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'org-1' } })
    );
  });

  it('refuses a used invite', async () => {
    const { repository } = setup({ usedBy: { id: 'user-1' } });
    expect(await repository.canUseInvite('invite-1', 'org-1')).toBe(false);
  });

  it('refuses an invite of a team that no longer exists', async () => {
    const { repository } = setup({ org: null });
    expect(await repository.canUseInvite('invite-1', 'org-1')).toBe(false);
  });

  it('refuses a team whose plan cannot take members', async () => {
    vi.stubEnv('STRIPE_PUBLISHABLE_KEY', 'pk');
    const { repository } = setup({
      org: { id: 'org-1', subscription: { subscriptionTier: 'STANDARD' } },
    });
    expect(await repository.canUseInvite('invite-1', 'org-1')).toBe(false);
  });

  it('keeps adding members as before', async () => {
    const free = setup();
    expect(
      await free.repository.addUserToOrg('user-2', 'invite-1', 'org-1', 'USER')
    ).toEqual({ organizationId: 'org-1' });
    expect(free.user.update).toHaveBeenCalledWith({
      where: { id: 'user-2' },
      data: { inviteId: 'invite-1' },
    });

    const used = setup({ usedBy: { id: 'user-1' } });
    expect(
      await used.repository.addUserToOrg('user-2', 'invite-1', 'org-1', 'USER')
    ).toBe(false);
    expect(used.userOrganization.create).not.toHaveBeenCalled();
  });
});
