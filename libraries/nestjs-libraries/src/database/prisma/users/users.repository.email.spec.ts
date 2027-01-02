import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, Provider } from '@prisma/client';
import { UsersRepository } from '@gitroom/nestjs-libraries/database/prisma/users/users.repository';

// A Postgres with the current schema. Without it the file skips itself.
const url = process.env.SECRETS_TEST_DATABASE_URL;

describe.skipIf(!url)('getUserByEmail on Postgres', () => {
  let db: PrismaClient;
  let repository: UsersRepository;
  beforeAll(() => {
    db = new PrismaClient({ datasources: { db: { url } } });
    repository = new UsersRepository({ model: db } as any, null!);
  });
  afterAll(() => db.$disconnect());

  // every test has a domain of its own, so the rows of others do not matter
  const newDomain = () => `${randomUUID()}.test`;
  const addUser = async (
    email: string,
    data: { deletedAt?: Date; createdAt?: Date; providerName?: Provider } = {}
  ) => {
    const { id } = await db.user.create({
      data: { email, providerName: 'LOCAL', timezone: 0, ...data },
      select: { id: true },
    });
    return id;
  };
  const find = async (email: string) =>
    (await repository.getUserByEmail(email))?.id;

  it.each([
    ['a_b', 'a1b'],
    ['a%b', 'a12b'],
    ['a\\b', 'ab'],
    ['a\\_b', 'a_b'],
  ])('tells %s and %s apart', async (name, other) => {
    const domain = newDomain();
    const otherId = await addUser(`${other}@${domain}`);
    expect(await find(`${name}@${domain}`)).toBeUndefined();

    const id = await addUser(`${name}@${domain}`);
    expect(await find(`${name}@${domain}`)).toBe(id);
    expect(await find(`${other}@${domain}`)).toBe(otherId);
  });

  it('finds the account among many similar addresses', async () => {
    const domain = newDomain();
    await db.user.createMany({
      data: Array.from({ length: 60 }, (_, i) => ({
        email: `a${i + 10}b@${domain}`,
        providerName: 'LOCAL' as const,
        timezone: 0,
      })),
    });
    const id = await addUser(`a__b@${domain}`);
    expect(await find(`a__b@${domain}`)).toBe(id);
  });

  it.each([
    ['ivan_p', 'Ivan_P'],
    ['Ivan_P', 'ivan_p'],
    ['иван_п', 'Иван_П'],
  ])('finds %s typed as %s', async (stored, typed) => {
    const domain = newDomain();
    const id = await addUser(`${stored}@${domain}`);
    expect(await find(`${typed}@${domain}`)).toBe(id);
  });

  it.each([
    ['Ivan', 'ivan'],
    ['ivan', 'Ivan'],
  ])('%s and %s: as typed, otherwise the older one', async (older, newer) => {
    const domain = newDomain();
    // the newer account is stored first
    const newerId = await addUser(`${newer}@${domain}`, {
      createdAt: new Date('2026-02-01'),
    });
    const olderId = await addUser(`${older}@${domain}`, {
      createdAt: new Date('2026-01-01'),
    });
    expect(await find(`${older}@${domain}`)).toBe(olderId);
    expect(await find(`${newer}@${domain}`)).toBe(newerId);
    expect(await find(`IVAN@${domain}`)).toBe(olderId);
  });

  it('skips deleted accounts and accounts of other providers', async () => {
    const domain = newDomain();
    await addUser(`ivan@${domain}`, { deletedAt: new Date() });
    await addUser(`ivan@${domain}`, { providerName: 'GOOGLE' });
    expect(await find(`ivan@${domain}`)).toBeUndefined();
  });
});
