import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// outside a Next build next/font/local only throws; the options are checked
const { localFont } = vi.hoisted(() => ({
  localFont: vi.fn((options: any) => ({ className: options.src[0].path })),
}));
vi.mock('next/font/local', () => ({ default: localFont }));

const dir = join(
  process.cwd(),
  'apps/frontend/src/components/layout/fonts'
);
const subsets: Record<string, string> = {
  'cyrillic-ext': 'U+0460-052F',
  vietnamese: 'U+0102-0103',
  'latin-ext': 'U+0100-02BA',
  latin: 'U+0000-00FF',
};

const faces = () =>
  localFont.mock.calls.flatMap(([options]) =>
    options.src.map((file: any) => ({
      ...file,
      preload: options.preload !== false,
      family: options.declarations.find((d: any) => d.prop === 'font-family')
        ?.value,
      range: options.declarations.find((d: any) => d.prop === 'unicode-range')
        ?.value,
    }))
  );

const expectFaces = (weight: string) => {
  // latin is the last one: the last face wins where the ranges overlap
  expect(
    faces().map(({ path, style, weight, preload }) => ({
      path,
      style,
      weight,
      preload,
    }))
  ).toEqual(
    Object.keys(subsets).flatMap((subset) =>
      ['normal', 'italic'].map((style) => ({
        path: `./plus-jakarta-sans-${subset}${
          style === 'italic' ? '-italic' : ''
        }.woff2`,
        style,
        weight,
        preload: subset === 'latin',
      }))
    )
  );
  for (const { path, family, range } of faces()) {
    expect(existsSync(join(dir, path)), path).toBe(true);
    expect(family).toBe("'Plus Jakarta Sans'");
    const subset = path.match(/sans-(.+?)(-italic)?\.woff2$/)![1];
    expect(range.startsWith(subsets[subset]), path).toBe(true);
  }
  for (const [options] of localFont.mock.calls) {
    // Next would compute other numbers and Russian text would change its size
    expect(options.adjustFontFallback).toBe(false);
  }
};

// Turbopack names the variable in the class, not the declared family: without
// the family in the list the page would be drawn with Arial
const expectFamilies = () =>
  expect(localFont.mock.calls.at(-1)![0].fallback).toEqual([
    'Plus Jakarta Sans',
    'Plus Jakarta Sans Fallback',
  ]);

describe('Plus Jakarta Sans', () => {
  beforeAll(() => {
    localFont.mockClear();
  });

  it('has the weights 500 and 600 on every page', async () => {
    const { jakartaSans } = await import('./jakarta.font');
    expectFaces('500 600');
    expect(jakartaSans.className).toBe('./plus-jakarta-sans-latin.woff2');
    expectFamilies();
  });

  it('adds the weight 700 in the workspace', async () => {
    localFont.mockClear();
    const { jakartaSansBold } = await import('./jakarta.bold.font');
    expectFaces('700');
    expect(jakartaSansBold.className).toBe('./plus-jakarta-sans-latin.woff2');
    expectFamilies();
  });

  it('draws Russian text with Arial of the same size as before', () => {
    const styles = readFileSync(join(dir, 'jakarta.fallback.css'), 'utf8');
    for (const line of [
      "font-family: 'Plus Jakarta Sans Fallback';",
      "src: local('Arial');",
      'ascent-override: 98.88%;',
      'descent-override: 21.15%;',
      'line-gap-override: 0%;',
      'size-adjust: 104.98%;',
    ]) {
      expect(styles).toContain(line);
    }
  });

  it('keeps the weight 700 out of the other pages', () => {
    // a stylesheet both modules import is built into one file with the weight
    // 700, and that file is then loaded on the sign-in pages and in /m
    const styles = (file: string) =>
      readFileSync(join(dir, file), 'utf8').match(/import '.+\.css'/g);
    expect(styles('jakarta.font.ts')).toEqual([
      "import './jakarta.fallback.css'",
    ]);
    expect(styles('jakarta.bold.font.ts')).toBeNull();
  });

  it('comes with its license', () => {
    expect(readFileSync(join(dir, 'OFL.txt'), 'utf8')).toContain(
      'The Plus Jakarta Sans Project Authors'
    );
  });
});
