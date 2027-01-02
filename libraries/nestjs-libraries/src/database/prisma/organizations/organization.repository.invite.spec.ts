import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrganizationRepository } from './organization.repository';

const setup = ({
  usedBy = null as unknown,
  first = { id: 'org-1', deletedAt: null } as unknown,
  subscription = null as unknown,
  deletedAt = null as unknown,
} = {}) => {
  const user = {
    findFirst: vi.fn(async () => usedBy),
    update: vi.fn(async () => ({})),
  };
  const organization = {
    findFirst: vi.fn(async ({ orderBy }: any) =>
      orderBy ? first : { subscription, deletedAt }
    ),
  };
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

beforeEach(() => {
  vi.stubEnv('BILLING_PROVIDER', '');
  vi.stubEnv('STRIPE_PUBLISHABLE_KEY', '');
  vi.stubEnv('STRIPE_SECRET_KEY', '');
});
afterEach(() => vi.unstubAllEnvs());

describe('OrganizationRepository.canInviteNewUser', () => {
  it('accepts an unused invite of the first organization', async () => {
    const { repository, user, organization } = setup();
    expect(await repository.canInviteNewUser('invite-1', 'org-1')).toBe(true);
    // the oldest one, deleted or not; the id decides between equal dates
    expect(organization.findFirst).toHaveBeenCalledWith({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, deletedAt: true },
    });
    expect(user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { inviteId: 'invite-1' } })
    );
  });

  it('refuses an invite of any other organization', async () => {
    const { repository } = setup();
    expect(await repository.canInviteNewUser('invite-1', 'org-2')).toBe(false);
  });

  it('passes the right to nobody once the first organization is deleted', async () => {
    const { repository } = setup({
      first: { id: 'org-1', deletedAt: new Date() },
    });
    expect(await repository.canInviteNewUser('invite-1', 'org-1')).toBe(false);
    expect(await repository.canInviteNewUser('invite-1', 'org-2')).toBe(false);
  });

  it('refuses a used invite', async () => {
    const { repository } = setup({ usedBy: { id: 'user-1' } });
    expect(await repository.canInviteNewUser('invite-1', 'org-1')).toBe(false);
  });

  it('refuses when the plan cannot take members', async () => {
    vi.stubEnv('STRIPE_PUBLISHABLE_KEY', 'pk');
    const { repository } = setup({
      subscription: { subscriptionTier: 'STANDARD' },
    });
    expect(await repository.canInviteNewUser('invite-1', 'org-1')).toBe(false);
  });
});

describe('OrganizationRepository.addUserToOrg', () => {
  it('adds a person by an invite of any organization', async () => {
    const { repository, user, userOrganization } = setup();
    expect(
      await repository.addUserToOrg('user-2', 'invite-1', 'org-2', 'USER')
    ).toEqual({ organizationId: 'org-1' });
    expect(userOrganization.create).toHaveBeenCalledWith({
      data: { role: 'USER', userId: 'user-2', organizationId: 'org-2' },
    });
    expect(user.update).toHaveBeenCalledWith({
      where: { id: 'user-2' },
      data: { inviteId: 'invite-1' },
    });
  });

  it('refuses a used invite', async () => {
    const { repository, userOrganization } = setup({
      usedBy: { id: 'user-1' },
    });
    expect(
      await repository.addUserToOrg('user-2', 'invite-1', 'org-1', 'USER')
    ).toBe(false);
    expect(userOrganization.create).not.toHaveBeenCalled();
  });

  it('refuses an invite of a deleted organization', async () => {
    const { repository, user, userOrganization } = setup({
      deletedAt: new Date(),
    });
    expect(
      await repository.addUserToOrg('user-2', 'invite-1', 'org-2', 'USER')
    ).toBe(false);
    expect(userOrganization.create).not.toHaveBeenCalled();
    expect(user.update).not.toHaveBeenCalled();
  });
});
