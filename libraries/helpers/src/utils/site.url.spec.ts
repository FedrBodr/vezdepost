import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appUrl, siteUrl, urlLabel } from './site.url';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('siteUrl', () => {
  it.each([
    [undefined, 'https://vezdepost.ru'],
    ['', 'https://vezdepost.ru'],
    ['https://example.test', 'https://example.test'],
    ['https://example.test/', 'https://example.test'],
  ])('%j is %s', (value, url) => {
    expect(siteUrl(value)).toBe(url);
  });
});

describe('appUrl', () => {
  it.each([
    [undefined, 'https://app.vezdepost.ru'],
    ['', 'https://app.vezdepost.ru'],
    ['https://app.example.test', 'https://app.example.test'],
  ])('with FRONTEND_URL %j is %s', (value, url) => {
    vi.stubEnv('FRONTEND_URL', value);
    expect(appUrl()).toBe(url);
  });
});

describe('urlLabel', () => {
  it.each([
    ['https://vezdepost.ru', 'vezdepost.ru'],
    ['http://localhost:4200', 'localhost:4200'],
    ['https://example.test/help/', 'example.test/help'],
    ['mailto:help@example.test', 'help@example.test'],
    ['mailto:help@example.test?subject=Hi', 'help@example.test'],
  ])('%s is shown as %s', (url, label) => {
    expect(urlLabel(url)).toBe(label);
  });
});

describe('addresses in the code', () => {
  const root = process.cwd();
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? sources(join(dir, entry.name))
        : /\.([cm]?[jt]sx?|json)$/.test(entry.name) &&
          !/\.spec\./.test(entry.name)
        ? [join(dir, entry.name)]
        : []
    );
  const files = ['apps', 'libraries']
    .flatMap((parent) =>
      readdirSync(join(root, parent), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .flatMap((entry) => sources(join(root, parent, entry.name, 'src')))
    )
    .map((file) => ({
      path: relative(root, file),
      source: readFileSync(file, 'utf8'),
    }));

  it('our site and contacts are written only as defaults of the settings', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(
      files
        .filter(({ source }) =>
          /vezdepost\.ru|fedrbodr@|t\.me\/fedrbodr/i.test(source)
        )
        .map(({ path }) => path)
        .sort(),
      'Use siteUrl() or appUrl() for the site and the app, supportUrl of useVariables() for the contact.'
    ).toEqual([
      // PRIVACY_POLICY_URL
      'apps/frontend/src/components/auth/register.tsx',
      // SUPPORT_URL
      'apps/frontend/src/components/launches/channel-support-link.tsx',
      'apps/frontend/src/components/onboarding/onboarding.guides.tsx',
      // a comment
      'libraries/helpers/src/utils/first.touch.ts',
      'libraries/helpers/src/utils/site.url.ts',
      // DISABLE_ONBOARDING_EMAILS
      'libraries/nestjs-libraries/src/onboarding/onboarding.emails.ts',
    ]);
  });

  it.each(['(app)', '(extension)', '(provider)'])(
    'the %s layout gives the settings to the interface',
    (group) => {
      const layout = readFileSync(
        join(root, `apps/frontend/src/app/${group}/layout.tsx`),
        'utf8'
      );
      expect(layout).toContain("siteUrl={process.env.SITE_URL || ''}");
      expect(layout).toContain("supportUrl={process.env.SUPPORT_URL || ''}");
    }
  );
});
