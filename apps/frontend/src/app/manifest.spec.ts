import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import manifest from './manifest';

const publicFile = (src: string) => `apps/frontend/public${src}`;
const size = (src: string) => {
  const png = readFileSync(publicFile(src));
  return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
};
const hash = (path: string) =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

it('installs with the Vezdepost sign', () => {
  const icons = manifest().icons!;
  for (const icon of icons) {
    expect(existsSync(publicFile(icon.src))).toBe(true);
    expect(size(icon.src)).toBe(icon.sizes);
  }
  // the same file as on the landing page
  expect(hash(publicFile('/icons/vezdepost-192.png'))).toBe(
    hash('deploy/landing/assets/favicon-192.png')
  );
  // without it Android puts the sign on a white circle
  expect(icons.some(({ purpose }) => purpose === 'maskable')).toBe(true);
});
