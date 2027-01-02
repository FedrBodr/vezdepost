import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { startMcp } from '@gitroom/nestjs-libraries/chat/start.mcp';
import { ClippingService } from '@gitroom/nestjs-libraries/database/prisma/clipping/clipping.service';
import { IntegrationRepository } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.repository';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { OAuthRepository } from '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.repository';
import { OAuthService } from '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.service';
import { OrganizationRepository } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.repository';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { TelegramAssistantLinkRepository } from '@gitroom/nestjs-libraries/database/prisma/telegram-assistant/telegram.assistant.link.repository';
import { TelegramAssistantLinkService } from '@gitroom/nestjs-libraries/database/prisma/telegram-assistant/telegram.assistant.link.service';
import { UsersRepository } from '@gitroom/nestjs-libraries/database/prisma/users/users.repository';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { MemoryKeyValueStore } from '@gitroom/nestjs-libraries/integrations/social/telegram.kv.store';
import { AuthMiddleware } from './auth.middleware';
import { PublicAuthMiddleware } from './public.auth.middleware';
import { SettingsController } from '@gitroom/backend/api/routes/settings.controller';
import { UsersController } from '@gitroom/backend/api/routes/users.controller';

const redis = vi.hoisted(() => new Map<string, string>());
vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: async (key: string) => redis.get(key) ?? null,
    set: async (key: string, value: string) => redis.set(key, value),
    del: async (key: string) => redis.delete(key),
  },
}));
vi.mock('@gitroom/nestjs-libraries/sentry/initialize.sentry', () => ({
  setSentryUserContext: vi.fn(),
}));
vi.mock('@gitroom/nestjs-libraries/chat/mastra.service', () => ({
  MastraService: class {},
}));
vi.mock('@gitroom/nestjs-libraries/chat/load.tools.service', () => ({
  LoadToolsService: class {},
}));
vi.mock('@mastra/mcp', () => ({
  MCPServer: class {
    async startHTTP({ res }: any) {
      res.status(200).json({ ok: true });
    }
  },
}));

type Row = Record<string, any>;

// The repositories run their real queries: this answers the part of Prisma they
// use, with the relations taken from the schema
const memoryPrisma = (): any => {
  const models = new Map(
    Prisma.dmmf.datamodel.models.map((model) => [model.name, model])
  );
  const tables = new Map<string, Row[]>();
  const rows = (model: string) =>
    tables.get(model) ?? tables.set(model, []).get(model)!;
  const field = (model: string, name: string) =>
    models.get(model)!.fields.find((f) => f.name === name);

  const related = (model: string, row: Row, name: string) => {
    const own = field(model, name)!;
    const other = models
      .get(own.type)!
      .fields.find((f) => f.relationName === own.relationName && f !== own)!;
    const [from, to] = own.relationFromFields?.length
      ? [own.relationFromFields[0], own.relationToFields![0]]
      : [other.relationToFields![0], other.relationFromFields![0]];
    return rows(own.type).filter((r) => r[to] === row[from]);
  };

  const matches = (model: string, row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([name, value]) => {
      if (value === undefined) return true;
      if (name === 'OR') {
        return value.some((one: Row) => matches(model, row, one));
      }
      const found = field(model, name);
      // a compound unique key, e.g. userId_organizationId
      if (!found) {
        if (Object.keys(value).join('_') !== name) {
          throw new Error(`Unsupported filter ${name}`);
        }
        return matches(model, row, value);
      }
      if (found.kind === 'object') {
        if (found.isList && Object.keys(value).join() !== 'some') {
          throw new Error(`Unsupported relation filter ${name}`);
        }
        const others = related(model, row, name);
        return found.isList
          ? others.some((r) => matches(found.type, r, value.some))
          : others.some((r) => matches(found.type, r, value));
      }
      if (value === null || typeof value !== 'object') {
        return (row[name] ?? null) === value;
      }
      const unknown = Object.keys(value).find(
        (key) => !['not', 'in', 'equals', 'mode'].includes(key)
      );
      if (unknown) throw new Error(`Unsupported filter ${name}.${unknown}`);
      return (
        (!('not' in value) || (row[name] ?? null) !== value.not) &&
        (!('in' in value) || value.in.includes(row[name])) &&
        (!('equals' in value) ||
          String(row[name]).toLowerCase() === value.equals.toLowerCase())
      );
    });

  const project = (model: string, row: Row, args: Row = {}): Row => {
    const result: Row = args.select ? {} : { ...row };
    for (const [name, value] of Object.entries(
      args.select ?? args.include ?? {}
    )) {
      if (!value) continue;
      const found = field(model, name)!;
      if (found.kind !== 'object') {
        result[name] = row[name];
        continue;
      }
      const options = value === true ? {} : (value as Row);
      const list = related(model, row, name)
        .filter((r) => matches(found.type, r, options.where))
        .map((r) => project(found.type, r, options));
      result[name] = found.isList ? list : list[0] ?? null;
    }
    return result;
  };

  const table = (model: string) => {
    const find = (args: Row = {}) =>
      rows(model).filter((row) => matches(model, row, args.where));
    const create = async (args: Row) => {
      const defaults = Object.fromEntries(
        models
          .get(model)!
          .fields.filter((f) => f.kind !== 'object')
          .map((f) => [
            f.name,
            typeof f.default === 'object' && f.default && 'name' in f.default
              ? f.default.name === 'now'
                ? new Date()
                : randomUUID()
              : f.default ?? null,
          ])
      );
      const row = { ...defaults, ...args.data };
      rows(model).push(row);
      return project(model, row, args);
    };
    const update = async (args: Row) => {
      const [row] = find(args);
      if (!row) throw new Error(`${model} to update not found`);
      return project(model, Object.assign(row, args.data), args);
    };
    const findFirst = async (args: Row) =>
      find(args).map((row) => project(model, row, args))[0] ?? null;
    const deleteMany = async (args: Row) => {
      const found = find(args);
      tables.set(
        model,
        rows(model).filter((row) => !found.includes(row))
      );
      return { count: found.length };
    };
    return {
      create,
      update,
      findFirst,
      findUnique: findFirst,
      findMany: async (args: Row) =>
        find(args).map((row) => project(model, row, args)),
      updateMany: async (args: Row) => {
        const found = find(args);
        found.forEach((row) => Object.assign(row, args.data));
        return { count: found.length };
      },
      upsert: async (args: Row) =>
        find(args).length
          ? update({ where: args.where, data: args.update })
          : create({ data: args.create }),
      deleteMany,
      delete: async (args: Row) => {
        if (!find(args).length) throw new Error(`${model} to delete not found`);
        return deleteMany(args);
      },
    };
  };

  return Object.fromEntries(
    [...models.keys()].map((name) => [
      name[0].toLowerCase() + name.slice(1),
      table(name),
    ])
  );
};

const prisma = memoryPrisma();
const model = { model: prisma } as any;
const none = {} as any;

const organizationRepository = new OrganizationRepository(model, model, model);
const oauthRepository = new OAuthRepository(model, model, model);
const linkRepository = new TelegramAssistantLinkRepository(model, model);
const integrationRepository = new IntegrationRepository(
  model,
  model,
  model,
  model,
  model,
  model,
  model
);
const organizations = new OrganizationService(organizationRepository, none);
const oauth = new OAuthService(oauthRepository);
const users = new UsersService(
  new UsersRepository(model, model),
  organizationRepository,
  integrationRepository,
  none,
  oauthRepository,
  linkRepository
);
const assistant = new TelegramAssistantLinkService(
  linkRepository,
  new MemoryKeyValueStore(),
  'bot',
  'bot'
);
const media = new MediaService(
  none,
  none,
  none,
  none,
  none,
  organizationRepository
);
const clipping = new ClippingService(
  none,
  none,
  organizations,
  none,
  none,
  none,
  none,
  none,
  none
);
const publicApi = new PublicAuthMiddleware(organizations, oauth);
const session = new AuthMiddleware(organizations, users);
const profile = new UsersController(
  none,
  none,
  none,
  organizations,
  users,
  none,
  none,
  none
);
const settings = new SettingsController(organizations);

const encrypt = (value: string) => AuthChecker.fixedEncryption(value);
const id = (name: string) => `${name}-${randomUUID()}`;

const addUser = async (data: Row = {}) => {
  const userId = id('user');
  return prisma.user.create({
    data: {
      id: userId,
      email: `${userId}@example.test`,
      providerName: 'LOCAL',
      timezone: 0,
      activated: true,
      ...data,
    },
  });
};
const addOrg = async () => {
  const orgId = id('org');
  await prisma.organization.create({
    data: { id: orgId, name: orgId, apiKey: encrypt(`key-${orgId}`) },
  });
  return { id: orgId, key: encrypt(`key-${orgId}`) };
};
const addMember = (userId: string, organizationId: string, data: Row = {}) =>
  prisma.userOrganization.create({ data: { userId, organizationId, ...data } });
const addOwner = async (data: Row = {}) => {
  const user = await addUser(data);
  const org = await addOrg();
  await addMember(user.id, org.id, { role: 'SUPERADMIN' });
  return { user, org };
};
const addApp = async (organizationId?: string) => {
  const clientId = id('client');
  return prisma.oAuthApp.create({
    data: {
      name: 'App',
      redirectUrl: 'https://app.test/callback',
      clientId,
      clientSecret: encrypt('secret'),
      organizationId: organizationId ?? null,
    },
  });
};
const addToken = async (
  userId: string,
  organizationId: string,
  oauthApp?: Row
) => {
  const token = id('pos_token');
  await prisma.oAuthAuthorization.create({
    data: {
      oauthAppId: (oauthApp ?? (await addApp())).id,
      userId,
      organizationId,
      accessToken: encrypt(token),
    },
  });
  return token;
};

const response = () => {
  const res: any = { statusCode: 200, setHeader: vi.fn() };
  res.status = (code: number) => ((res.statusCode = code), res);
  res.writeHead = res.status;
  res.json = vi.fn(() => res);
  res.send = vi.fn(() => res);
  res.end = vi.fn(() => res);
  return res;
};

const callPublicApi = async (key: string, headers: Row = {}) => {
  const req: any = { headers: { authorization: key, ...headers }, path: '/' };
  const res = response();
  const next = vi.fn();
  await publicApi.use(req, res, next);
  return { status: next.mock.calls.length ? 200 : res.statusCode, req };
};

const mcpRoutes = new Map<string, any>();
const callMcp = async (path: string, token: string) => {
  const req: any = {
    path: '/',
    baseUrl: path,
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    rawHeaders: [],
  };
  const res = response();
  await mcpRoutes.get(path)(req, res, vi.fn());
  return res.statusCode;
};

const callUserInfo = (token: string) =>
  oauth.getUserInfo(`Bearer ${token}`).then(
    () => 200,
    (err) => err.getStatus()
  );

// Every door an app token opens
const appAccess = async (token: string) => [
  (await callPublicApi(token)).status,
  await callMcp('/mcp', token),
  await callMcp('/mcp-oauth-dynamic', token),
  await callUserInfo(token),
];
const allowed = [200, 200, 200, 200];
const refused = [401, 401, 401, 401];

const signedIn = async (user: any) => {
  const next = vi.fn();
  await session
    .use(
      {
        headers: { auth: AuthChecker.signSessionJWT({ id: user.id }) },
        cookies: {},
        method: 'GET',
      } as any,
      response(),
      next
    )
    .catch(() => undefined);
  return next.mock.calls.length === 1;
};

beforeEach(async () => {
  redis.clear();
  vi.stubEnv('JWT_SECRET', 'test-secret');
  vi.stubEnv('NEXT_PUBLIC_BACKEND_URL', 'https://api.test');
  vi.stubEnv('FRONTEND_URL', 'https://app.test');
  vi.stubEnv('BILLING_PROVIDER', '');
  vi.stubEnv('STRIPE_PUBLISHABLE_KEY', '');
  vi.stubEnv('STRIPE_SECRET_KEY', '');
  vi.stubEnv('OPENAI_OAUTH_CLIENT_ID', 'openai');
  vi.spyOn(oauth as any, 'allowsEmailClaims').mockReturnValue(true);

  const services: Row = {
    MastraService: {
      mastra: async () => ({
        getAgent: () => ({ listTools: async () => ({}) }),
      }),
    },
    LoadToolsService: { loadTools: async () => ({}) },
    OrganizationService: organizations,
    OAuthService: oauth,
  };
  await startMcp({
    get: (type: { name: string }) => services[type.name],
    use: (paths: string | string[], handler: unknown) =>
      [paths].flat().forEach((path) => mcpRoutes.set(path, handler)),
  } as any);
});

describe('the in-memory database', () => {
  it.each<[string, (db: any) => Promise<unknown>]>([
    ['NOT', (db) => db.user.findMany({ where: { NOT: { id: 'user-1' } } })],
    ['AND', (db) => db.user.findMany({ where: { AND: [{ id: 'user-1' }] } })],
    [
      'a relation filter other than some',
      (db) => db.user.findMany({ where: { organizations: { none: {} } } }),
    ],
    [
      'deleting a row that is not there',
      (db) => db.user.delete({ where: { id: 'user-2' } }),
    ],
  ])('refuses %s', async (_name, query) => {
    const db = memoryPrisma();
    await db.user.create({ data: { id: 'user-1' } });
    await expect(query(db)).rejects.toThrow();
  });
});

describe('access of a connected app', () => {
  it('works for a member, an owner and a super admin in their own organization', async () => {
    const { user: owner, org } = await addOwner();
    const member = await addUser();
    await addMember(member.id, org.id);
    const { user: admin, org: adminOrg } = await addOwner({
      isSuperAdmin: true,
    });

    expect(await appAccess(await addToken(owner.id, org.id))).toEqual(allowed);
    expect(await appAccess(await addToken(member.id, org.id))).toEqual(allowed);
    expect(await appAccess(await addToken(admin.id, adminOrg.id))).toEqual(
      allowed
    );
  });

  it.each<[string, (ids: { userId: string; orgId: string }) => Promise<any>]>([
    [
      'the person is deleted',
      ({ userId }) =>
        prisma.user.update({
          where: { id: userId },
          data: { deletedAt: new Date() },
        }),
    ],
    [
      'the organization is deleted',
      ({ orgId }) =>
        prisma.organization.update({
          where: { id: orgId },
          data: { deletedAt: new Date() },
        }),
    ],
    [
      'the membership is disabled',
      ({ userId, orgId }) =>
        prisma.userOrganization.updateMany({
          where: { userId, organizationId: orgId },
          data: { disabled: true },
        }),
    ],
    [
      'there is no membership',
      ({ userId, orgId }) =>
        prisma.userOrganization.deleteMany({
          where: { userId, organizationId: orgId },
        }),
    ],
  ])('is refused when %s', async (_name, change) => {
    const { org } = await addOwner();
    const member = await addUser();
    await addMember(member.id, org.id);
    const token = await addToken(member.id, org.id);
    expect(await appAccess(token)).toEqual(allowed);

    await change({ userId: member.id, orgId: org.id });
    expect(await appAccess(token)).toEqual(refused);
  });

  it('follows the membership of each organization separately', async () => {
    const { org: team } = await addOwner();
    const { user, org: own } = await addOwner();
    await addMember(user.id, team.id);
    const teamToken = await addToken(user.id, team.id);
    const ownToken = await addToken(user.id, own.id);

    await organizationRepository.deleteTeamMember(team.id, user.id);
    expect(await appAccess(teamToken)).toEqual(refused);
    expect(await appAccess(ownToken)).toEqual(allowed);

    await addMember(user.id, team.id);
    expect(await appAccess(teamToken)).toEqual(allowed);
  });

  it('keeps the memberships out of the answer', async () => {
    const { user, org } = await addOwner();
    const found = await oauth.getOrgByOAuthToken(
      await addToken(user.id, org.id)
    );
    expect(found).toMatchObject({ userId: user.id, organizationId: org.id });
    expect(found!.user).toEqual({
      id: user.id,
      email: user.email,
      activated: true,
    });
  });

  it('leaves the organization override to the API key of a super admin', async () => {
    const { user, org } = await addOwner({ isSuperAdmin: true });
    const { org: other } = await addOwner();
    const headers = { 'x-postiz-org': other.id };

    const byKey = await callPublicApi(org.key, headers);
    expect(byKey.status).toBe(200);
    expect(byKey.req.org.id).toBe(other.id);
    expect(
      (await callPublicApi(await addToken(user.id, org.id), headers)).status
    ).toBe(403);
  });
});

describe('the API key of an organization', () => {
  const shownKey = async (userId: string, orgId: string, headers: Row = {}) => {
    const req: any = {
      headers: {
        auth: AuthChecker.signSessionJWT({ id: userId }),
        showorg: orgId,
        ...headers,
      },
      cookies: {},
      method: 'GET',
    };
    await session.use(req, response(), vi.fn());
    expect(req.org.id).toBe(orgId);
    return (await profile.getSelf(req.user, req.org, req)).publicApi;
  };
  const addTeam = async (owner: Row = {}) => {
    const { user, org } = await addOwner(owner);
    const admin = await addUser();
    await addMember(admin.id, org.id, { role: 'ADMIN' });
    const member = await addUser();
    await addMember(member.id, org.id);
    return { owner: user, admin, member, org };
  };

  it('is shown to the owner and the admins of a team', async () => {
    const { owner, admin, member, org } = await addTeam();

    expect(await shownKey(owner.id, org.id)).toBe(org.key);
    expect(await shownKey(admin.id, org.id)).toBe(org.key);
    expect(await shownKey(member.id, org.id)).toBe('');
  });

  it('is shown to the owner only in the team of a super admin', async () => {
    const { owner, admin, member, org } = await addTeam({ isSuperAdmin: true });

    expect(await shownKey(owner.id, org.id)).toBe(org.key);
    expect(await shownKey(admin.id, org.id)).toBe('');
    expect(await shownKey(member.id, org.id)).toBe('');
  });

  it('is shown to every super admin with a role of an admin', async () => {
    const { org } = await addTeam({ isSuperAdmin: true });
    const second = await addUser({ isSuperAdmin: true });
    await addMember(second.id, org.id, { role: 'ADMIN' });

    expect(await shownKey(second.id, org.id)).toBe(org.key);
  });

  it('is shown to a super admin who looks at the account of an admin', async () => {
    const { owner, admin, org } = await addTeam({ isSuperAdmin: true });
    const membership = await prisma.userOrganization.findFirst({
      where: { userId: admin.id, organizationId: org.id },
    });

    expect(
      await shownKey(owner.id, org.id, { impersonate: membership.id })
    ).toBe(org.key);
  });

  it.each(['ADMIN', 'USER'])(
    'stays with the admins of a team a super admin joined as %s',
    async (role) => {
      const { owner, admin, org } = await addTeam();
      const guest = await addUser({ isSuperAdmin: true });
      await addMember(guest.id, org.id, { role });

      expect(await shownKey(owner.id, org.id)).toBe(org.key);
      expect(await shownKey(admin.id, org.id)).toBe(org.key);
    }
  );

  it('opens other organizations only for a super admin who owns the team', async () => {
    const { org: other } = await addOwner();
    const own = await addOwner({ isSuperAdmin: true });
    const joined = await addOrg();
    const guest = await addUser({ isSuperAdmin: true });
    await addMember(guest.id, joined.id, { role: 'ADMIN' });

    expect(await organizations.canUseSuperAdminApi(own.org.id)).toBe(true);
    expect(await organizations.canUseSuperAdminApi(joined.id)).toBe(false);
    expect(
      (await callPublicApi(joined.key, { 'x-postiz-org': other.id })).status
    ).toBe(403);
  });

  it('is replaced without being sent back', async () => {
    const { owner, org } = await addTeam();

    expect(await profile.rotateApiKey({ id: org.id } as any)).toEqual({
      id: org.id,
    });
    const replaced = await shownKey(owner.id, org.id);
    expect(replaced).toBeTruthy();
    expect(replaced).not.toBe(org.key);
  });

  it('is not a part of the answer about the short links', async () => {
    const { org } = await addTeam();

    expect(
      await settings.updateShortlinkPreference({ id: org.id } as any, {
        shortlink: 'YES',
      })
    ).toEqual({ shortlink: 'YES' });
    expect(
      await settings.getShortlinkPreference({ id: org.id } as any)
    ).toEqual({ shortlink: 'YES' });
  });
});

describe('a deleted account', () => {
  const linkCode = async (userId: string, orgId: string) =>
    new URL(await assistant.createLinkUrl(userId, orgId)).searchParams.get(
      'start'
    )!;
  const uploadTicket = async (orgId: string) =>
    media.createUploadTicket(orgId, await media.createUploadSession(orgId));
  const clippingTicket = async (orgId: string) => {
    const ticket = id('ticket');
    redis.set(
      `clippingTicket:${ticket}`,
      JSON.stringify({ org: orgId, id: 'clipping' })
    );
    return ticket;
  };
  const exchange = (app: Row, code: string) =>
    oauth.exchangeCodeForToken(code, app.clientId, 'secret').then(
      () => true,
      () => false
    );

  // One of everything that gives access, and what each of them answers
  const connect = async (user: Row, org: { id: string; key: string }) => {
    const token = await addToken(user.id, org.id);
    const app = await addApp();
    const code = id('code');
    await oauthRepository.createAuthorization({
      oauthAppId: app.id,
      userId: user.id,
      organizationId: org.id,
      authorizationCode: encrypt(code),
      codeExpiresAt: new Date(Date.now() + 60_000),
    });
    const messengerId = id('messenger');
    await linkRepository.upsertLink('telegram', messengerId, user.id, org.id);
    const start = await linkCode(user.id, org.id);
    const upload = await uploadTicket(org.id);
    const clip = await clippingTicket(org.id);

    return async () => ({
      session: await signedIn(user),
      apiKey: (await callPublicApi(org.key)).status === 200,
      token: (await appAccess(token)).every((status) => status === 200),
      code: await exchange(app, code),
      invite: !!(await organizations.addUserToOrg(
        (
          await addUser()
        ).id,
        id('invite'),
        org.id,
        'USER'
      )),
      assistant: !!(await assistant.findLink(messengerId)),
      assistantCode: !!(await assistant.consumeLinkCode(start, id('new'))),
      upload: !!(await media.getUploadTicket(upload)),
      clipping: !!(await clipping.getWidgetTicket(clip)),
    });
  };
  const every = (value: boolean) => ({
    session: value,
    apiKey: value,
    token: value,
    code: value,
    invite: value,
    assistant: value,
    assistantCode: value,
    upload: value,
    clipping: value,
  });

  it('has no access left, and the neighbour keeps theirs', async () => {
    const { user, org } = await addOwner();
    const neighbour = await addOwner();
    const access = await connect(user, org);
    const neighbourAccess = await connect(neighbour.user, neighbour.org);

    await users.deleteAccount(user.id);

    expect(await access()).toEqual(every(false));
    expect(await neighbourAccess()).toEqual(every(true));
  });

  it('withdraws what was issued, and keeps whose organization it was', async () => {
    const { user, org } = await addOwner();
    const { org: team } = await addOwner();
    await addMember(user.id, team.id);
    await addToken(user.id, org.id);
    await addToken(user.id, team.id);
    await linkRepository.upsertLink('max', id('m'), user.id, team.id);
    // somebody who used to be in the deleted organization
    const former = await addUser();
    await addToken(former.id, org.id);
    await linkRepository.upsertLink('max', id('m'), former.id, org.id);

    await users.deleteAccount(user.id);

    const where = { OR: [{ userId: user.id }, { organizationId: org.id }] };
    const issued = await prisma.oAuthAuthorization.findMany({ where });
    expect(issued).toHaveLength(3);
    expect(issued.every((one: Row) => one.revokedAt)).toBe(true);
    expect(await prisma.telegramAssistantLink.findMany({ where })).toEqual([]);
    expect(
      await prisma.organization.findFirst({ where: { id: org.id } })
    ).toMatchObject({ apiKey: null, deletedAt: expect.any(Date) });
    expect(
      (
        await prisma.userOrganization.findMany({ where: { userId: user.id } })
      ).map((one: Row) => one.organizationId)
    ).toEqual([org.id]);
  });

  it.each<[string, () => { mockRejectedValueOnce(value: unknown): unknown }]>([
    [
      'the app authorizations',
      () => vi.spyOn(oauthRepository, 'revokeAllForUser'),
    ],
    ['the assistant links', () => vi.spyOn(linkRepository, 'deleteByUserId')],
  ])('can be deleted again after a failure on %s', async (_name, step) => {
    const { user, org } = await addOwner();
    const access = await connect(user, org);
    step().mockRejectedValueOnce(new Error('database is unavailable'));

    await expect(users.deleteAccount(user.id)).rejects.toThrow(
      'database is unavailable'
    );
    expect(await signedIn(user)).toBe(true);

    await users.deleteAccount(user.id);
    expect(await access()).toEqual(every(false));
    expect(
      await prisma.user.findFirst({ where: { id: user.id } })
    ).toMatchObject({ deletedAt: expect.any(Date) });
    expect(
      await prisma.organization.findFirst({ where: { id: org.id } })
    ).toMatchObject({ deletedAt: expect.any(Date) });
  });

  it('closes the app of the deleted organization for everybody', async () => {
    const { user, org } = await addOwner();
    const customer = await addOwner();
    const app = await addApp(org.id);
    const token = await addToken(customer.user.id, customer.org.id, app);
    const otherToken = await addToken(customer.user.id, customer.org.id);
    await expect(
      oauth.validateAuthorizationRequest(app.clientId)
    ).resolves.toBeTruthy();

    await users.deleteAccount(user.id);

    await expect(
      oauth.validateAuthorizationRequest(app.clientId)
    ).rejects.toThrow();
    expect(await appAccess(token)).toEqual(refused);
    expect(await appAccess(otherToken)).toEqual(allowed);
  });

  it('adds no member to a deleted organization', async () => {
    const { user, org } = await addOwner();
    await users.deleteAccount(user.id);
    const invited = await addUser();

    expect(
      await organizations.addUserToOrg(invited.id, id('i'), org.id, 'USER')
    ).toBe(false);
    expect(
      await prisma.userOrganization.findMany({ where: { userId: invited.id } })
    ).toEqual([]);
  });
});
