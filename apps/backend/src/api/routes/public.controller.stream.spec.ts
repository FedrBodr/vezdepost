import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { TrackService } from '@gitroom/nestjs-libraries/track/track.service';
import { AgentGraphInsertService } from '@gitroom/nestjs-libraries/agent/agent.graph.insert.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { OnboardingService } from '@gitroom/nestjs-libraries/database/prisma/onboarding/onboarding.service';
import { PublicController } from './public.controller';

// every name is public, the addresses themselves are checked elsewhere
vi.mock('node:dns/promises', () => ({
  default: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] },
}));

const request = globalThis.fetch;
const video = 'https://app.example.com/uploads/2027/01/02/a.mp4';

describe('GET /public/stream', () => {
  let app: INestApplication;
  let base: string;
  const storage = vi.fn();

  const stream = (url: string, init?: RequestInit) =>
    request(`${base}/public/stream?url=${encodeURIComponent(url)}`, init);

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PublicController],
      providers: [
        TrackService,
        AgentGraphInsertService,
        PostsService,
        SubscriptionService,
        OnboardingService,
      ].map((provide) => ({ provide, useValue: {} })),
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(() => app.close());

  beforeEach(() => {
    vi.stubEnv('FRONTEND_URL', 'https://app.example.com');
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('UPLOAD_PREVIOUS_URLS', '');
    vi.stubGlobal('fetch', storage);
    storage.mockReset();
    storage.mockImplementation(
      async () =>
        new Response('video', {
          headers: { 'content-type': 'video/mp4', 'content-length': '5' },
        })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('streams a video of the uploads', async () => {
    const response = await stream(video);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('video');
    expect(storage.mock.calls[0][0]).toBe(video);
  });

  it('streams a video of the bucket when it is the storage', async () => {
    const url = 'https://files.example.net/a.mp4';
    vi.stubEnv('CLOUDFLARE_BUCKET_URL', 'https://files.example.net');
    expect((await stream(url)).status).toBe(400);

    vi.stubEnv('STORAGE_PROVIDER', 'cloudflare');
    expect((await stream(url)).status).toBe(200);
  });

  it.each(['application/json', undefined])(
    'always answers with a video, stored type: %s',
    async (type) => {
      storage.mockImplementation(
        async () =>
          new Response(new TextEncoder().encode('video'), {
            headers: type ? { 'content-type': type } : {},
          })
      );
      const response = await stream(video);

      expect(response.headers.get('content-type')).toBe('video/mp4');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('content-security-policy')).toBe(
        "default-src 'none'; sandbox; frame-ancestors 'none'"
      );
    }
  );

  it.each([
    'https://other.example/a.mp4',
    'https://other.example/uploads/a.mp4',
    'https://app.example.com.other.example/uploads/a.mp4',
    'https://app.example.com/api/a.mp4',
    'https://app.example.com/uploads/../api/a.mp4',
  ])('refuses a file outside the uploads: %s', async (url) => {
    const response = await stream(url);

    expect(response.status).toBe(400);
    expect(storage).not.toHaveBeenCalled();
  });

  it.each([
    'https://other.example/a.mp4',
    '//other.example/uploads/a.mp4',
    '/api/a.mp4',
  ])('refuses a redirect outside the uploads: %s', async (location) => {
    storage.mockImplementationOnce(
      async () => new Response(null, { status: 302, headers: { location } })
    );
    const response = await stream(video);

    expect(response.status).toBe(400);
    expect(storage).toHaveBeenCalledTimes(1);
  });

  it('follows a redirect inside the uploads', async () => {
    storage.mockImplementationOnce(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: '/uploads/b.mp4' },
        })
    );
    const response = await stream(video);

    expect(response.status).toBe(200);
    expect(storage.mock.calls[1][0]).toBe(
      'https://app.example.com/uploads/b.mp4'
    );
  });
});
