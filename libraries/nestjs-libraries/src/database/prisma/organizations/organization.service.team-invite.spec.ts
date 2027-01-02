import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { OrganizationRepository } from './organization.repository';
import { OrganizationService } from './organization.service';

type Member = {
  userId: string;
  organizationId: string;
  role: string;
  disabled: boolean;
};

const people: Record<string, { id: string; email: string; inviteId?: string }> =
  {};
let members: Member[] = [];
let teams: Record<string, { name: string; deletedAt: Date | null }> = {};
let subscription: unknown = null;

// The queries of the repository run for real against these rows
const organization = {
  findFirst: vi.fn(async ({ where, select, orderBy }: any) => {
    if (orderBy) {
      return { id: 'team', deletedAt: null };
    }
    const team = teams[where.id];
    if (!team || ('deletedAt' in where && team.deletedAt)) {
      return null;
    }
    return {
      name: team.name,
      deletedAt: team.deletedAt,
      subscription,
      users: members
        .filter(
          (member) =>
            member.organizationId === where.id &&
            select.users?.where.userId.in.includes(member.userId)
        )
        .map((member) => ({
          ...member,
          user: { email: people[member.userId].email },
        })),
    };
  }),
};
const userOrganization = {
  create: vi.fn(async ({ data }: any) => {
    if (
      members.some(
        (member) =>
          member.userId === data.userId &&
          member.organizationId === data.organizationId
      )
    ) {
      throw Object.assign(new Error('unique'), { code: 'P2002' });
    }
    members.push({ disabled: false, ...data });
    return data;
  }),
};
const user = {
  findFirst: vi.fn(
    async ({ where }: any) =>
      Object.values(people).find((one) => one.inviteId === where.inviteId) ||
      null
  ),
  update: vi.fn(async ({ where, data }: any) =>
    Object.assign(people[where.id], data)
  ),
};
const service = new OrganizationService(
  new OrganizationRepository(
    { model: { organization } } as any,
    { model: { userOrganization } } as any,
    { model: { user } } as any
  ),
  {} as any
);

const invite = (fields: Record<string, unknown> = {}) =>
  ({
    email: '',
    role: 'USER',
    orgId: 'team',
    id: 'invite-1',
    invitedBy: 'admin',
    ...fields,
  } as any);
const join = (person: string, fields?: Record<string, unknown>) =>
  service.joinByInvite(people[person] as any, invite(fields));
const look = (person: string, fields?: Record<string, unknown>) =>
  service.getTeamInvite(people[person] as any, invite(fields));
const teamOf = (userId: string) =>
  members
    .filter((member) => member.userId === userId)
    .map((member) => member.organizationId);

beforeEach(async () => {
  for (const key of [
    'BILLING_PROVIDER',
    'STRIPE_PUBLISHABLE_KEY',
    'STRIPE_SECRET_KEY',
  ]) {
    vi.stubEnv(key, '');
  }
  for (const id of ['admin', 'owner2', 'ann', 'bob', 'kim', 'lee', 'max']) {
    people[id] = { id, email: `${id}@example.test` };
  }
  teams = {
    team: { name: 'Team', deletedAt: null },
    second: { name: 'Second', deletedAt: null },
  };
  members = [
    { userId: 'admin', organizationId: 'team', role: 'ADMIN', disabled: false },
    {
      userId: 'owner2',
      organizationId: 'second',
      role: 'SUPERADMIN',
      disabled: false,
    },
  ];
  subscription = null;
  await ioRedis.del('invite-used:invite-1');
  await ioRedis.del('invite-used:invite-2');
  await ioRedis.del('invite-registration:invite-1');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('an invite the person can accept', () => {
  it('tells who invites, where and as whom, and adds nobody by itself', async () => {
    expect(await look('ann')).toEqual({
      state: 'open',
      organization: 'Team',
      role: 'USER',
      invitedBy: 'admin@example.test',
    });
    expect(teamOf('ann')).toEqual([]);
  });

  it('adds the person with the role of the invite', async () => {
    expect(await join('ann', { role: 'ADMIN' })).toEqual({
      state: 'joined',
      id: 'team',
    });
    expect(members.at(-1)).toMatchObject({
      userId: 'ann',
      organizationId: 'team',
      role: 'ADMIN',
    });
    // the previous version looks here
    expect(people.ann.inviteId).toBe('invite-1');
  });

  it('accepts the address of the invite in any case', async () => {
    expect(await join('ann', { email: 'Ann@Example.test' })).toMatchObject({
      state: 'joined',
    });
  });

  it('accepts a link made before the inviter was written into it', async () => {
    expect(await look('ann', { invitedBy: undefined })).toEqual({
      state: 'open',
      organization: 'Team',
      role: 'USER',
      invitedBy: null,
    });
    expect(await join('ann', { invitedBy: undefined })).toMatchObject({
      state: 'joined',
    });
  });

  it('accepts an invite of the owner', async () => {
    expect(
      await join('ann', { orgId: 'second', invitedBy: 'owner2' })
    ).toMatchObject({ state: 'joined', id: 'second' });
  });
});

describe('an invite for somebody else', () => {
  it.each([
    'bob@example.test',
    // not a text
    { a: 1 },
    0,
  ])('%j: says so, without the address, and adds nobody', async (email) => {
    const seen = await look('ann', { email });
    expect(seen).toMatchObject({ state: 'other_email', organization: 'Team' });
    expect(JSON.stringify(seen)).not.toContain('bob@');
    expect(await join('ann', { email })).toEqual({ state: 'other_email' });
    expect(teamOf('ann')).toEqual([]);
    expect(await join('bob', { email: 'bob@example.test' })).toMatchObject({
      state: 'joined',
    });
  });

  it('refuses a person without an address when the invite names one', async () => {
    people.ann.email = '';
    expect(await join('ann', { email: 'bob@example.test' })).toEqual({
      state: 'other_email',
    });
  });
});

describe('a member of the team', () => {
  it.each([false, true])('disabled=%s: spends nothing', async (disabled) => {
    members.push({
      userId: 'ann',
      organizationId: 'team',
      role: 'USER',
      disabled,
    });
    expect(await look('ann')).toMatchObject({ state: 'member' });
    expect(await join('ann', { role: 'ADMIN' })).toEqual({ state: 'member' });
    expect(await join('bob')).toMatchObject({ state: 'joined' });
  });

  it('who was added a moment ago leaves the invite to others', async () => {
    userOrganization.create.mockRejectedValueOnce(
      Object.assign(new Error('unique'), { code: 'P2002' })
    );
    expect(await join('ann')).toEqual({ state: 'member' });
    expect(await join('bob')).toMatchObject({ state: 'joined' });
  });
});

describe('an invite that is not valid', () => {
  const refused = async (fields?: Record<string, unknown>) => {
    expect(await look('ann', fields)).toBe(false);
    expect(await join('ann', fields)).toBe(false);
    expect(teamOf('ann')).toEqual([]);
  };

  it('of a deleted team', () => {
    teams.team.deletedAt = new Date();
    return refused();
  });
  it('of a team that is not there', () => refused({ orgId: 'nowhere' }));
  it('when the plan takes no members', () => {
    vi.stubEnv('STRIPE_PUBLISHABLE_KEY', 'pk');
    subscription = { subscriptionTier: 'STANDARD' };
    return refused();
  });
  it('when the inviter is not in the team', () => {
    members = members.filter((member) => member.userId !== 'admin');
    return refused();
  });
  it('when the inviter is disabled', () => {
    members[0].disabled = true;
    return refused();
  });
  it('when the inviter is not an admin', () => {
    members[0].role = 'USER';
    return refused();
  });
  it.each([0, '', null, { in: ['admin'] }])(
    'when the inviter is %j',
    (invitedBy) => refused({ invitedBy })
  );
});

describe('one invite adds one person', () => {
  it('when several accept at once', async () => {
    const results = await Promise.all(
      ['ann', 'bob', 'kim', 'lee', 'max'].map((person) => join(person))
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(members.filter((one) => one.organizationId === 'team')).toHaveLength(
      2
    );
  });

  it('also after that person accepts another one', async () => {
    await join('ann');
    await join('ann', {
      id: 'invite-2',
      orgId: 'second',
      invitedBy: 'owner2',
    });
    expect(people.ann.inviteId).toBe('invite-2');
    expect(await look('bob')).toBe(false);
    expect(await join('bob')).toBe(false);
  });

  it('and opens closed registration to nobody after that', async () => {
    expect(await service.canInviteNewUser('invite-1', 'team')).toBe(true);
    await join('ann');
    people.ann.inviteId = 'invite-2';
    expect(await service.canInviteNewUser('invite-1', 'team')).toBe(false);
  });

  it('who signed up with it where registration is closed', async () => {
    await ioRedis.set('invite-registration:invite-1', 'ann');
    expect(await look('bob')).toBe(false);
    expect(await join('bob')).toBe(false);
    expect(await join('ann')).toMatchObject({ state: 'joined' });
  });

  it('whose second answer finds them in the team', async () => {
    // the first answer, from another tab, comes between the check and the mark
    const set = ioRedis.set.bind(ioRedis);
    vi.spyOn(ioRedis, 'set').mockImplementationOnce((async (...args: any[]) => {
      expect(await join('ann')).toMatchObject({ state: 'joined' });
      return (set as any)(...args);
    }) as any);
    expect(await join('ann')).toEqual({ state: 'member' });
  });

  it('accepted in the previous version', async () => {
    people.bob.inviteId = 'invite-1';
    expect(await look('ann')).toBe(false);
    expect(await join('ann')).toBe(false);
  });

  it('keeps the mark for as long as a link lives', async () => {
    const set = vi.spyOn(ioRedis, 'set');
    await join('ann');
    expect(set).toHaveBeenCalledWith(
      'invite-used:invite-1',
      '1',
      'EX',
      172800,
      'NX'
    );
  });

  it('keeps the mark when it is unknown whether the person was added', async () => {
    userOrganization.create.mockRejectedValueOnce(new Error('connection lost'));
    await expect(join('ann')).rejects.toThrow('connection lost');
    expect(await join('bob')).toBe(false);
  });
});

describe('without an answer from Redis', () => {
  it('adds nobody when it fails', async () => {
    vi.spyOn(ioRedis, 'set').mockRejectedValue(new Error('redis is down'));
    await expect(join('ann')).rejects.toThrow();
    expect(teamOf('ann')).toEqual([]);
  });

  it.each(['get', 'set'] as const)(
    'does not wait for %s longer than three seconds',
    async (command) => {
      vi.useFakeTimers();
      vi.spyOn(ioRedis, command).mockReturnValue(new Promise(() => undefined));
      const result = expect(join('ann')).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(3000);
      await result;
      expect(teamOf('ann')).toEqual([]);
    }
  );
});
