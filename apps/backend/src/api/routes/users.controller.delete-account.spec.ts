import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpException } from '@nestjs/common';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { UsersController } from './users.controller';

vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
}));
vi.mock('@sentry/nestjs', () => ({ metrics: { count: vi.fn() } }));
vi.mock('@gitroom/nestjs-libraries/sentry/initialize.sentry', () => ({
  setSentryUserContext: vi.fn(),
}));
vi.mock('@gitroom/nestjs-libraries/chat/mastra.service', () => ({
  MastraService: class {},
}));

const localUser = {
  id: 'user-1',
  email: 'User@Example.test',
  password: AuthChecker.hashPassword('secret-1'),
};
const socialUser = { id: 'user-2', email: 'social@example.test', password: null };

const setup = (dbUser: any) => {
  const repository = { getUserById: vi.fn(async () => dbUser) };
  const usersService = new UsersService(
    repository as any,
    {} as any,
    {} as any,
    {} as any
  );
  vi.spyOn(usersService, 'getOrgsToDeleteForAccount').mockResolvedValue([]);
  const deleteAccount = vi
    .spyOn(usersService, 'deleteAccount')
    .mockResolvedValue({ deletedOrgs: [] });
  const payment = { cancelAllSubscriptions: vi.fn() };
  const controller = new UsersController(
    {} as any,
    payment as any,
    {} as any,
    {} as any,
    usersService,
    {} as any,
    {} as any,
    {} as any
  );
  const res: any = {};
  res.cookie = vi.fn(() => res);
  res.header = vi.fn(() => res);
  res.status = vi.fn(() => res);
  res.send = vi.fn(() => res);
  return { controller, deleteAccount, res };
};

const req = (contentType = 'application/json') =>
  ({ headers: { 'content-type': contentType }, cookies: {} } as any);

const expect400 = async (action: Promise<unknown>) => {
  const error = await action.then(
    () => null,
    (e) => e
  );
  expect(error).toBeInstanceOf(HttpException);
  expect(error.getStatus()).toBe(400);
};

describe('POST /user/delete-account confirmation', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
  });

  it('rejects a request without confirmation', async () => {
    const { controller, deleteAccount, res } = setup(localUser);
    await expect400(controller.deleteAccount(localUser as any, {}, req(), res));
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it('rejects a wrong password', async () => {
    const { controller, deleteAccount, res } = setup(localUser);
    await expect400(
      controller.deleteAccount(localUser as any, { password: 'nope' }, req(), res)
    );
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it('rejects a form post even with the right password', async () => {
    const { controller, deleteAccount, res } = setup(localUser);
    await expect400(
      controller.deleteAccount(
        localUser as any,
        { password: 'secret-1' },
        req('application/x-www-form-urlencoded'),
        res
      )
    );
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it('deletes with the right password', async () => {
    const { controller, deleteAccount, res } = setup(localUser);
    await controller.deleteAccount(
      localUser as any,
      { password: 'secret-1' },
      req(),
      res
    );
    expect(deleteAccount).toHaveBeenCalledWith('user-1');
    expect(res.header).toHaveBeenCalledWith('logout', 'true');
  });

  it('asks accounts without a password for their email', async () => {
    const { controller, deleteAccount, res } = setup(socialUser);
    await expect400(
      controller.deleteAccount(
        socialUser as any,
        { email: 'other@example.test' },
        req(),
        res
      )
    );
    await controller.deleteAccount(
      socialUser as any,
      { email: ' Social@Example.test ' },
      req(),
      res
    );
    expect(deleteAccount).toHaveBeenCalledWith('user-2');
  });
});
