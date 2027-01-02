import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../../..');
const skipped = ['node_modules', 'dist', '.next', 'coverage'];

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return skipped.includes(entry.name) ? [] : sources(path);
    }
    return /\.[cm]?[jt]sx?$/.test(entry.name) &&
      !/\.spec\.[jt]sx?$/.test(entry.name)
      ? [path]
      : [];
  });

const files = ['apps', 'libraries']
  .flatMap((dir) => sources(join(root, dir)))
  .map((path) => ({
    file: relative(root, path),
    source: readFileSync(path, 'utf8'),
  }));

const count = (pattern: RegExp) =>
  Object.fromEntries(
    files
      .map(({ file, source }) => [file, source.match(pattern)?.length ?? 0])
      .filter(([, matches]) => matches)
  );

// A new token gets its own purpose (signPurposeJWT), see docs/PROJECT.md.
// These lists only shrink.
describe('token signing contract', () => {
  it('signs with the shared key only where it always did', () => {
    expect(count(/\bsignJWT\b/g)).toEqual({
      'apps/backend/src/api/routes/billing.controller.ts': 1,
      'libraries/helpers/src/auth/auth.service.ts': 1,
      'libraries/nestjs-libraries/src/integrations/social/nostr.provider.ts': 1,
    });
  });

  it('accepts the shared key only for stored and already sent values', () => {
    expect(count(/\bverifyJWT\b/g)).toEqual({
      'libraries/helpers/src/auth/auth.service.ts': 1,
      'libraries/nestjs-libraries/src/integrations/social/nostr.provider.ts': 2,
      'libraries/nestjs-libraries/src/integrations/social/skool.provider.ts': 1,
      'libraries/nestjs-libraries/src/onboarding/onboarding.token.ts': 1,
    });
  });

  it('reads the key in one place', () => {
    expect(Object.keys(count(/env(\.|\[['"])JWT_SECRET/g))).toEqual([
      'libraries/helpers/src/auth/auth.service.ts',
    ]);
  });

  it('uses jsonwebtoken directly only for keys of other services', () => {
    expect(Object.keys(count(/['"]jsonwebtoken['"]/g)).sort()).toEqual([
      'apps/backend/src/api/routes/users.controller.ts',
      'apps/backend/src/services/auth/providers/apple.provider.ts',
      'libraries/helpers/src/auth/auth.service.ts',
    ]);
  });
});
