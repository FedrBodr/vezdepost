import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShortLinkService } from './short.link.service';

const provider = ShortLinkService.provider;

beforeEach(() => {
  vi.stubEnv('FRONTEND_URL', 'https://app.example.com');
  ShortLinkService.provider = {
    shortLinkDomain: 'short.example',
    convertLinkToShortLink: vi.fn(async () => 'https://short.example/1'),
  } as any;
});

afterEach(() => {
  ShortLinkService.provider = provider;
  vi.unstubAllEnvs();
});

describe('ShortLinkService.convertTextToShortLinks', () => {
  it('shortens the links and leaves the files of our storage', async () => {
    const service = new ShortLinkService();

    await expect(
      service.convertTextToShortLinks('org-1', [
        '<p>https://site.example.com/page</p><img src="https://app.example.com/uploads/2026/12/01/a.png">',
      ])
    ).resolves.toEqual([
      '<p>https://short.example/1</p><img src="https://app.example.com/uploads/2026/12/01/a.png">',
    ]);
  });
});
