import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { UsersRepository } from '@gitroom/nestjs-libraries/database/prisma/users/users.repository';

// A Postgres with the current schema. Without it the file skips itself.
const url = process.env.SECRETS_TEST_DATABASE_URL;

describe.skipIf(!url)('updatePassword on Postgres', () => {
  let connections: PrismaClient[];
  beforeAll(() => {
    connections = [1, 2].map(
      () => new PrismaClient({ datasources: { db: { url } } })
    );
  });
  afterAll(() => Promise.all(connections.map((db) => db.$disconnect())));

  const repositories = () =>
    connections.map((db) => new UsersRepository({ model: db } as any, null!));
  const addUser = async (data: { deletedAt?: Date } = {}) => {
    const id = randomUUID();
    await connections[0].user.create({
      data: {
        id,
        email: `${id}@example.test`,
        providerName: 'LOCAL',
        timezone: 0,
        ...data,
      },
    });
    return id;
  };
  const stored = (id: string) =>
    connections[0].user.findUniqueOrThrow({
      where: { id },
      select: { password: true, sessionsValidAfter: true },
    });

  it('two connections change the password once, every time', async () => {
    const id = await addUser();
    let changedAt: Date | null = null;
    for (let round = 0; round < 5; round++) {
      const passwords = ['first', 'second'].map((name) => `${name}-${round}`);
      const answers = await Promise.all(
        repositories().map((repository, i) =>
          repository.updatePassword(id, passwords[i], changedAt)
        )
      );
      expect([...answers].sort()).toEqual([false, true]);

      const user = await stored(id);
      expect(
        AuthService.comparePassword(
          passwords[answers.indexOf(true)],
          user.password!
        )
      ).toBe(true);
      expect(user.sessionsValidAfter).not.toEqual(changedAt);
      changedAt = user.sessionsValidAfter;
    }
  });

  it('leaves a deleted account as it is', async () => {
    const id = await addUser({ deletedAt: new Date() });
    const [repository] = repositories();
    expect(await repository.updatePassword(id, 'secret-2', null)).toBe(false);
    expect(await stored(id)).toEqual({
      password: null,
      sessionsValidAfter: null,
    });
  });
});
