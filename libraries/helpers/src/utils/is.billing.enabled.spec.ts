import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { billingProviderName, isBillingEnabled } from './is.billing.enabled';

const use = (values: Record<string, string>) => {
  for (const name of [
    'BILLING_PROVIDER',
    'STRIPE_PUBLISHABLE_KEY',
    'STRIPE_SECRET_KEY',
  ]) {
    vi.stubEnv(name, values[name]);
  }
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('isBillingEnabled', () => {
  it.each<[string, Record<string, string>, boolean]>([
    ['nothing is set', {}, false],
    [
      'everything is empty',
      { BILLING_PROVIDER: '', STRIPE_PUBLISHABLE_KEY: '', STRIPE_SECRET_KEY: '' },
      false,
    ],
    ['BILLING_PROVIDER is blank', { BILLING_PROVIDER: '  ' }, false],
    ['BILLING_PROVIDER is set', { BILLING_PROVIDER: 'other' }, true],
    ['the publishable key is set', { STRIPE_PUBLISHABLE_KEY: 'pk' }, true],
    ['the secret key is set', { STRIPE_SECRET_KEY: 'sk' }, true],
    [
      'both keys are set',
      { STRIPE_PUBLISHABLE_KEY: 'pk', STRIPE_SECRET_KEY: 'sk' },
      true,
    ],
    [
      'the provider and a key are set',
      { BILLING_PROVIDER: 'other', STRIPE_SECRET_KEY: 'sk' },
      true,
    ],
    [
      'the provider is blank and a key is set',
      { BILLING_PROVIDER: ' ', STRIPE_SECRET_KEY: 'sk' },
      true,
    ],
  ])('when %s', (_name, values, enabled) => {
    use(values);
    expect(isBillingEnabled()).toBe(enabled);
  });
});

describe('billingProviderName', () => {
  it.each<[string | undefined, string | undefined]>([
    [undefined, undefined],
    ['', undefined],
    ['  ', undefined],
    [' Stripe ', 'stripe'],
    ['OTHER', 'other'],
  ])('%j is %j', (value, name) => {
    use(value === undefined ? {} : { BILLING_PROVIDER: value });
    expect(billingProviderName()).toBe(name);
  });

  it('is not taken from the Stripe keys', () => {
    use({ STRIPE_PUBLISHABLE_KEY: 'pk', STRIPE_SECRET_KEY: 'sk' });
    expect(billingProviderName()).toBeUndefined();
  });
});

describe('billing settings', () => {
  const root = process.cwd();
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? sources(join(dir, entry.name))
        : /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.spec\./.test(entry.name)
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
  const lines = (pattern: RegExp, allowed: string[]) =>
    files
      .filter(({ path }) => !allowed.includes(path))
      .flatMap(({ path, source }) =>
        source
          .split('\n')
          .filter((line) => pattern.test(line))
          .map((line) => `${path}: ${line.trim()}`)
      );

  const helper = 'libraries/helpers/src/utils/is.billing.enabled.ts';
  const manager =
    'libraries/nestjs-libraries/src/services/payment/payment.provider.manager.ts';
  const layouts = ['(app)', '(extension)', '(provider)'].map(
    (group) => `apps/frontend/src/app/${group}/layout.tsx`
  );

  it('the Stripe keys are read only by Stripe itself', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(
      lines(/STRIPE_(PUBLISHABLE|SECRET|SIGNING)_KEY/, [
        helper,
        'libraries/nestjs-libraries/src/services/stripe.service.ts',
      ]),
      'Is billing on? Call isBillingEnabled() on the server, read billingEnabled from useVariables() in the interface.'
    ).toEqual([
      `${layouts[0]}: stripeClient={process.env.STRIPE_PUBLISHABLE_KEY!}`,
    ]);
  });

  it('the provider is chosen only by the payment provider manager', () => {
    expect(
      lines(/BILLING_PROVIDER|billingProviderName/, [helper, manager]),
      'Ask PaymentProviderManager for the provider, isBillingEnabled() whether billing is on.'
    ).toEqual([]);
  });

  it('the browser gets the answer from the layouts', () => {
    expect(
      lines(/isBillingEnabled|is\.billing\.enabled/, layouts).filter(
        (line) =>
          line.startsWith('apps/frontend/') ||
          line.startsWith('libraries/react-shared-libraries/')
      ),
      'The settings do not exist in the browser: read billingEnabled from useVariables().'
    ).toEqual([]);
  });
});
