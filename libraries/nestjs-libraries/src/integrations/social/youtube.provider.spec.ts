import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { YoutubeProvider } from './youtube.provider';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('YoutubeProvider.isAvailableForOrg', () => {
  it.each([
    [undefined, true],
    ['', true],
    ['   ', false],
    ['none', false],
    [',', false],
    ['org-1', true],
    [' org-2 , org-1 ', true],
    ['org-2', false],
    ['org-10', false],
  ])('YOUTUBE_ORG_IDS=%j for org-1 -> %s', (value, expected) => {
    vi.stubEnv('YOUTUBE_ORG_IDS', value);

    expect(new YoutubeProvider().isAvailableForOrg('org-1')).toBe(expected);
  });
});

describe('YoutubeProvider.generateAuthUrl', () => {
  it('asks Google for the four scopes the code uses', async () => {
    vi.stubEnv('FRONTEND_URL', 'https://app.example.com');
    vi.stubEnv('YOUTUBE_CLIENT_ID', 'client-id-fixture');

    const { url } = await new YoutubeProvider().generateAuthUrl();
    const params = new URL(url).searchParams;

    expect(params.get('scope')?.split(' ').sort()).toEqual([
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/youtube.readonly',
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/yt-analytics.readonly',
    ]);
    expect(params.get('redirect_uri')).toBe(
      'https://app.example.com/integrations/social/youtube'
    );
  });
});
