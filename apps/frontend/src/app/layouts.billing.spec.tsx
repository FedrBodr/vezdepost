import React, { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVariables } from '@gitroom/react/helpers/variable.context';

const { empty, pass } = vi.hoisted(() => ({
  empty: (): null => null,
  pass: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('next/font/google', () => ({
  Plus_Jakarta_Sans: () => ({ className: 'font' }),
}));
vi.mock('next/font/local', () => ({ default: () => ({ className: 'font' }) }));
vi.mock('next/script', () => ({
  default: (props: Record<string, string>) => (
    <script src={props.src} data-domain={props['data-domain']} />
  ),
}));
vi.mock('next-plausible', () => ({
  default: ({ domain, children }: { domain: string; children: ReactNode }) => (
    <>
      <script src="plausible" data-domain={domain} />
      {children}
    </>
  ),
}));
vi.mock('@dub/analytics/react', () => ({
  Analytics: ({ domainsConfig }: { domainsConfig: { refer: string } }) => (
    <script src="dub" data-domain={domainsConfig.refer} />
  ),
}));
vi.mock('@gitroom/react/translation/get.request.language', () => ({
  getRequestLanguage: async () => 'en',
}));
vi.mock('@gitroom/frontend/components/layout/layout.context', () => ({
  default: pass,
}));
vi.mock('@gitroom/frontend/components/layout/sentry.component', () => ({
  SentryComponent: pass,
}));
vi.mock('@gitroom/react/helpers/mantine.wrapper', () => ({
  MantineWrapper: pass,
}));
vi.mock('@gitroom/helpers/utils/utm.saver', () => ({ default: empty }));
vi.mock('@gitroom/frontend/components/layout/html.component', () => ({
  HtmlComponent: empty,
}));
vi.mock('@gitroom/frontend/components/new-layout/change.dir.client', () => ({
  ChangeDirClient: empty,
}));
vi.mock('@gitroom/frontend/components/layout/facebook.component', () => ({
  FacebookComponent: empty,
}));

import App from './(app)/layout';
import Extension from './(extension)/layout';
import Provider from './(provider)/layout';

vi.stubGlobal('React', React);

const BillingEnabled = () => <i>{String(useVariables().billingEnabled)}</i>;

const open = async (
  layout: typeof App,
  settings: Record<string, string> = {}
) => {
  for (const name of [
    'BILLING_PROVIDER',
    'STRIPE_PUBLISHABLE_KEY',
    'STRIPE_SECRET_KEY',
    'PLAUSIBLE_DOMAIN',
    'DATAFAST_WEBSITE_ID',
    'DATAFAST_DOMAIN',
    'DUB_REFER_DOMAIN',
    'YANDEX_METRIKA_ID',
  ]) {
    vi.stubEnv(name, settings[name] ?? '');
  }
  return renderToStaticMarkup(await layout({ children: <BillingEnabled /> }));
};

const stripe = { STRIPE_PUBLISHABLE_KEY: 'pk', STRIPE_SECRET_KEY: 'sk' };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each([
  ['(app)', App],
  ['(extension)', Extension],
  ['(provider)', Provider],
])('%s layout', (_name, layout) => {
  it.each([
    ['no settings', {}, false],
    ['both Stripe keys', stripe, true],
    ['BILLING_PROVIDER', { BILLING_PROVIDER: 'stripe' }, true],
    ['the publishable key alone', { STRIPE_PUBLISHABLE_KEY: 'pk' }, true],
    ['the secret key alone', { STRIPE_SECRET_KEY: 'sk' }, true],
  ])('with %s', async (_mode, settings, enabled) => {
    expect(await open(layout, settings)).toContain(`<i>${enabled}</i>`);
  });
});

describe('analytics', () => {
  it('is not loaded because billing is on', async () => {
    expect(await open(App, stripe)).not.toContain('<script');
  });

  it.each([
    ['Plausible', { PLAUSIBLE_DOMAIN: 'a.test' }, 'plausible'],
    [
      'DataFast',
      { DATAFAST_WEBSITE_ID: 'id', DATAFAST_DOMAIN: 'a.test' },
      'https://datafa.st/js/script.js',
    ],
    ['Dub', { DUB_REFER_DOMAIN: 'a.test' }, 'dub'],
  ])('%s is loaded for its own domain', async (_name, settings, src) => {
    expect((await open(App, settings)).match(/<script[^>]*>/g)).toEqual([
      `<script src="${src}" data-domain="a.test">`,
    ]);
  });

  it('DataFast needs a domain', async () => {
    expect(await open(App, { DATAFAST_WEBSITE_ID: 'id' })).not.toContain(
      '<script'
    );
  });
});
