import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { readLoginMethod } from '@gitroom/helpers/utils/last.login.method';
import { OrganizationRepository } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.repository';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { UsersRepository } from '@gitroom/nestjs-libraries/database/prisma/users/users.repository';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { CreateOrgUserDto } from '@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto';
import { LoginUserDto } from '@gitroom/nestjs-libraries/dtos/auth/login.user.dto';
import { AuthService } from './auth.service';

vi.mock('@gitroom/nestjs-libraries/newsletter/newsletter.service', () => ({
  NewsletterService: { register: vi.fn(async () => undefined) },
}));
vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
}));

// Returns what Prisma would: only the selected fields, or all but the omitted.
const project = (row: any, { select, omit }: any = {}): any => {
  if (Array.isArray(row)) {
    return row.map((item) => project(item, { select, omit }));
  }
  return Object.fromEntries(
    Object.entries(row)
      .filter(([key]) => (select ? !!select[key] : !omit?.[key]))
      .map(([key, value]) => [
        key,
        typeof select?.[key] === 'object' ? project(value, select[key]) : value,
      ])
  );
};

// The real services and repositories over a fake database, so the hint breaks
// here if a query or the token stops carrying the method of the account.
const setup = (stored?: { providerName: string }) => {
  const row = stored && {
    id: 'user-1',
    email: 'user@example.test',
    name: 'Алёна Ёжикова',
    password: AuthChecker.hashPassword('secret-1'),
    activated: true,
    providerId: 'provider-1',
    ...stored,
  };
  const prisma = {
    model: {
      user: {
        findFirst: async (args: any) =>
          row && row.providerName === args.where.providerName
            ? project(row, args)
            : null,
        findMany: async (args: any) =>
          row && row.providerName === args.where.providerName
            ? [project(row, args)]
            : [],
      },
      organization: {
        create: async ({ data, ...args }: any) =>
          project(
            {
              id: 'org-1',
              users: [
                { user: { id: 'user-2', ...data.users.create.user.create } },
              ],
            },
            args
          ),
      },
    },
  } as any;
  const organizations = new OrganizationRepository(prisma, prisma, prisma);
  const provider = {
    getToken: async () => 'provider-token',
    getUser: async () => ({ id: 'provider-1', email: 'user@example.test' }),
  };
  return new AuthService(
    new UsersService(
      new UsersRepository(prisma, prisma),
      organizations,
      {} as any,
      {} as any
    ),
    new OrganizationService(organizations, {
      emailActivationRequired: () => false,
    } as any),
    { activationRequired: () => false } as any,
    { getProvider: () => provider } as any,
    { startForNewUser: async () => undefined } as any
  );
};

const login = Object.assign(new LoginUserDto(), {
  provider: 'LOCAL',
  email: 'user@example.test',
  password: 'secret-1',
});
const registration = (body: Partial<CreateOrgUserDto>) =>
  Object.assign(new CreateOrgUserDto(), {
    email: 'new@example.test',
    company: 'Ёжик и Ко',
    ...body,
  });

describe('the session token tells how the person signed in', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
    delete process.env.DISALLOW_PLUS;
    delete process.env.DISABLE_REGISTRATION;
  });

  it('after a sign-in with a password', async () => {
    const service = setup({ providerName: 'LOCAL' });
    const { jwt } = await service.routeAuth('LOCAL', login, 'ip', 'ua');
    expect(AuthChecker.verifySessionJWT(jwt).name).toBe('Алёна Ёжикова');
    expect(readLoginMethod(jwt)).toBe('LOCAL');
  });

  it('after a registration with a password', async () => {
    const body = registration({ provider: 'LOCAL', password: 'secret-1' });
    const { jwt } = await setup().routeAuth('LOCAL', body, 'ip', 'ua');
    expect(readLoginMethod(jwt)).toBe('LOCAL');
  });

  it('after a registration through a service', async () => {
    const body = registration({ provider: 'GOOGLE', providerToken: 't' });
    const { jwt } = await setup().routeAuth('GOOGLE', body, 'ip', 'ua');
    expect(readLoginMethod(jwt)).toBe('GOOGLE');
  });

  it('after a return from a service to an existing account', async () => {
    const service = setup({ providerName: 'GOOGLE' });
    const { jwt } = await service.checkExists(
      'GOOGLE',
      'code',
      undefined,
      's',
      's'
    );
    expect(readLoginMethod(jwt!)).toBe('GOOGLE');
  });
});
