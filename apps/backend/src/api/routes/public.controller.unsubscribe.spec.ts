import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicController } from './public.controller';

vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
}));

const unsubscribe = async () => {
  const controller = new PublicController(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { unsubscribeByToken: vi.fn(async () => true) } as any
  );
  const res = {
    status: vi.fn().mockReturnThis(),
    type: vi.fn().mockReturnThis(),
    send: vi.fn(),
  };
  await controller.unsubscribeOnboarding('token', res as any);
  expect(res.status).toHaveBeenCalledWith(200);
  return res.send.mock.calls[0][0] as string;
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('PublicController.unsubscribeOnboarding', () => {
  it.each([undefined, ''])(
    'links vezdepost.ru while SITE_URL is %j',
    async (value) => {
      vi.stubEnv('SITE_URL', value);
      expect(await unsubscribe()).toContain(
        '<p>Готово — письма-подсказки больше не придут.</p><p><a href="https://vezdepost.ru">vezdepost.ru</a></p>'
      );
    }
  );

  it('links the configured site', async () => {
    vi.stubEnv('SITE_URL', 'https://example.test');
    const page = await unsubscribe();
    expect(page).toContain('<a href="https://example.test">example.test</a>');
    expect(page).not.toContain('vezdepost.ru');
  });
});
