// @vitest-environment jsdom
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18next from '@gitroom/react/translation/i18next';
import { languages } from '@gitroom/react/translation/i18n.config';
import { config as proxyConfig } from '@gitroom/frontend/proxy';
import { ModalManager } from './new-modal';
import { ChangeLanguageComponent, LanguageComponent } from './language.component';

// the billing screen is shown only when STRIPE_PUBLISHABLE_KEY is set
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({ stripeClient: 'pk_test_1', billingEnabled: true }),
}));
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => () => new Promise(() => undefined),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/billing',
  useSearchParams: () => new URLSearchParams(),
}));

// vitest compiles JSX of the components to React.createElement
vi.stubGlobal('React', React);

const frontend = join(process.cwd(), 'apps/frontend');
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(dir, entry.name))
      : /\.(tsx?|css|scss)$/.test(entry.name) && !entry.name.includes('.spec.')
      ? [join(dir, entry.name)]
      : []
  );

afterEach(cleanup);

describe('language flags', () => {
  it('are files of the app, one for every language', async () => {
    await act(async () => {
      await i18next.changeLanguage('en');
    });
    const { container } = render(
      <ModalManager>
        <LanguageComponent />
        <ChangeLanguageComponent />
      </ModalManager>
    );
    const flags = [...container.querySelectorAll('img')].map(
      (flag) => flag.getAttribute('src')!
    );
    expect(flags).toHaveLength(languages.length + 1);
    for (const flag of flags) {
      expect(flag).toMatch(/^\/icons\/flags\/[a-z]{2}\.svg$/);
      expect(existsSync(join(frontend, 'public', flag)), flag).toBe(true);
    }
    expect(
      readFileSync(join(frontend, 'public/icons/flags/LICENSE.txt'), 'utf8')
    ).toContain('The MIT License');
  });
});

describe('proxy', () => {
  it('leaves the flags alone: its answer would bring the old language cookie back', () => {
    const passes = (path: string) =>
      new RegExp(`^${proxyConfig.matcher}$`).test(path);

    expect(passes('/icons/flags/gb.svg')).toBe(false);
    for (const page of ['/', '/auth/login', '/launches', '/m', '/iconsets']) {
      expect(passes(page), page).toBe(true);
    }
  });
});

// the first import of the billing screen compiles a large part of the app
describe('Stripe', { timeout: 30_000 }, () => {
  it('is not loaded by opening a page that contains the billing screen', async () => {
    await import('@gitroom/frontend/components/billing/first.billing.component');
    // the package adds its script in a microtask after the import
    await new Promise((resolve) => setTimeout(resolve));
    expect(document.querySelector('script[src*="stripe"]')).toBeNull();
  });

  it('is loaded by the billing screen itself', async () => {
    const { FirstBillingComponent } = await import(
      '@gitroom/frontend/components/billing/first.billing.component'
    );
    render(<FirstBillingComponent />);
    await waitFor(() =>
      expect(document.querySelector('script[src*="js.stripe.com"]')).not.toBeNull()
    );
  });
});

describe('styles', () => {
  it('load nothing from other hosts', () => {
    const files = sources(join(frontend, 'src'));
    expect(files.length).toBeGreaterThan(100);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      if (/css$/.test(file)) {
        expect(source, file).not.toMatch(/(@import\s|url\()\s*(url\()?['"]?(https?:)?\/\//);
      }
      // importing a value from the main entry adds the script to the page
      expect(source, file).not.toMatch(
        /import (?!type )[^;]*from '@stripe\/stripe-js'/
      );
      // its first line imports a font from Google
      expect(source, file).not.toContain(
        'wallet-adapter-react-ui/styles.css'
      );
      // the build would download the font and fail without Google
      expect(source, file).not.toContain('next/font/google');
    }
  });

  it('keep the font of the wallet window in the app', () => {
    const dir = join(frontend, 'src/components/auth/providers');
    const styles = readFileSync(join(dir, 'wallet.styles.css'), 'utf8');
    const fonts = [...styles.matchAll(/url\('\.\/([^']+)'\)/g)].map(
      (match) => match[1]
    );
    expect(new Set(fonts).size).toBe(2);
    for (const license of ['fonts/OFL.txt', 'wallet.styles.LICENSE.txt']) {
      expect(existsSync(join(dir, license)), license).toBe(true);
    }
    // 600 falls back to 700, as with the original font list
    expect(styles.match(/font-weight: \d+;/g)!.slice(0, 6)).toEqual(
      ['400', '400', '500', '500', '700', '700'].map(
        (weight) => `font-weight: ${weight};`
      )
    );
    for (const font of fonts) {
      expect(existsSync(join(dir, font)), font).toBe(true);
    }
    // the rest is the file of the package
    const original = readFileSync(
      join(
        process.cwd(),
        'node_modules/@solana/wallet-adapter-react-ui/styles.css'
      ),
      'utf8'
    );
    expect(styles.slice(styles.indexOf('.wallet-adapter-button {'))).toBe(
      original.slice(original.indexOf('.wallet-adapter-button {'))
    );
  });
});
