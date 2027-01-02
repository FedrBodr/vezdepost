// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOGIN_METHODS,
  LoginMethod,
} from '@gitroom/helpers/utils/last.login.method';
import { languages } from '@gitroom/react/translation/i18n.config';

const { variables, query, fetch } = vi.hoisted(() => ({
  variables: { value: {} as Record<string, unknown> },
  query: { value: '' },
  fetch: vi.fn(),
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => variables.value,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(query.value),
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: any) => <a {...props}>{children}</a>,
}));
vi.mock('next/dynamic', () => ({
  default: () => () => <div data-testid="WALLET" />,
}));
vi.mock('@gitroom/helpers/utils/use.fire.events', () => ({
  useFireEvents: () => vi.fn(),
}));
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetch,
}));
vi.mock('@gitroom/react/helpers/use.track', () => ({
  useTrack: () => vi.fn(),
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT:
    () =>
    (_key: string, fallback: string, values: any = {}) =>
      fallback.replace(/{{(\w+)}}/g, (_all, name) => values[name]),
}));
vi.mock('@gitroom/frontend/components/auth/providers/google.provider', () => ({
  GoogleProvider: () => <div data-testid="GOOGLE" />,
}));
vi.mock('@gitroom/frontend/components/auth/providers/github.provider', () => ({
  GithubProvider: () => <div data-testid="GITHUB" />,
}));
vi.mock('@gitroom/frontend/components/auth/providers/apple.provider', () => ({
  AppleProvider: () => <div data-testid="APPLE" />,
}));
vi.mock('@gitroom/frontend/components/auth/providers/oauth.provider', () => ({
  OauthProvider: () => <div data-testid="GENERIC" />,
}));
vi.mock(
  '@gitroom/frontend/components/auth/providers/farcaster.provider',
  () => ({ FarcasterProvider: () => <div data-testid="FARCASTER" /> })
);
vi.mock('@gitroom/frontend/components/auth/providers/wallet.provider', () => ({
  default: () => <div data-testid="WALLET" />,
}));
vi.mock('@gitroom/frontend/components/layout/loading', () => ({
  LoadingComponent: () => <div data-testid="loading" />,
}));

import { Login } from './login';
import { Register } from './register';

// vitest compiles JSX of the page and its inputs to React.createElement
vi.stubGlobal('React', React);

const hint = () => screen.queryByText(/^Last sign-in in this browser: /);
const warning = () => screen.queryByText(/a new, separate account/);
const signIn = () =>
  screen
    .queryAllByRole('link', { name: 'Sign In' })
    .filter((link) => link.closest('[data-last-login-method]'));

beforeEach(() => {
  variables.value = { isGeneral: true };
  query.value = '';
});
afterEach(() => {
  cleanup();
  fetch.mockReset();
});

describe('the last sign-in method on the sign-in and sign-up pages', () => {
  it.each([
    ['LOCAL', 'Email and password'],
    ['GOOGLE', 'Google'],
  ] as const)('is shown for %s', (method, label) => {
    render(<Login lastMethod={method} />);
    expect(hint()?.textContent).toBe(`Last sign-in in this browser: ${label}`);
    expect(signIn()).toHaveLength(0);
    cleanup();

    render(<Register lastMethod={method} />);
    expect(hint()?.textContent).toBe(`Last sign-in in this browser: ${label}`);
    expect(signIn()[0].getAttribute('href')).toBe('/auth/login');
    expect(warning()).toBeNull();
  });

  it('is absent when nothing is remembered', () => {
    render(<Login />);
    expect(hint()).toBeNull();
    cleanup();
    render(<Register />);
    expect(hint()).toBeNull();
    expect(signIn()).toHaveLength(0);
  });

  const everything = {
    appleClientId: 'apple',
    neynarClientId: 'neynar',
    billingEnabled: true,
  };
  it.each([Login, Register])('does not offer a crypto wallet on %o', (Page) => {
    variables.value = { isGeneral: true, ...everything };
    render(<Page lastMethod="WALLET" />);
    expect(screen.queryByTestId('APPLE')).not.toBeNull();
    expect(screen.queryByTestId('WALLET')).toBeNull();
    expect(hint()).toBeNull();
  });

  // a method is mentioned exactly when the page offers it
  it.each([
    ['the usual setup', { isGeneral: true }],
    ['every service', { isGeneral: true, ...everything }],
    ['single sign-on', { isGeneral: true, genericOauth: true }],
    [
      'single sign-on next to every service',
      { isGeneral: true, genericOauth: true, ...everything },
    ],
    ['the not general mode', { isGeneral: false, ...everything }],
    [
      'single sign-on in the not general mode',
      { isGeneral: false, genericOauth: true },
    ],
  ])('follows the buttons of each page with %s', (_name, value) => {
    variables.value = value;
    for (const Page of [Login, Register]) {
      for (const method of LOGIN_METHODS) {
        render(<Page lastMethod={method} />);
        const offered =
          method === 'LOCAL'
            ? !!document.querySelector('input[name="password"]')
            : !!screen.queryByTestId(method);
        expect(!!hint(), `${Page.name} ${method}`).toBe(offered);
        cleanup();
      }
    }
  });
});

describe('the company form after a service without an account', () => {
  const openForm = async (lastMethod?: LoginMethod) => {
    query.value = 'provider=google&code=1&state=login-1';
    fetch.mockResolvedValue({ json: async () => ({ token: 'token' }) });
    render(<Register lastMethod={lastMethod} />);
    await waitFor(() =>
      expect(document.querySelector('input[name="company"]')).not.toBeNull()
    );
    expect(document.querySelector('input[name="password"]')).toBeNull();
  };

  it('warns about a second account and leads back to sign-in', async () => {
    await openForm('LOCAL');
    expect(warning()?.textContent).toBe(
      'The last sign-in in this browser used another method: Email and password. If you continue, a new, separate account will be created.'
    );
    expect(signIn()[0].getAttribute('href')).toBe('/auth/login');
    expect(hint()).toBeNull();
  });

  it.each([
    ['the same method', 'GOOGLE'],
    ['nothing remembered', undefined],
    ['a method that is switched off', 'APPLE'],
  ] as const)('says nothing with %s', async (_name, method) => {
    await openForm(method);
    expect(warning()).toBeNull();
    expect(hint()).toBeNull();
    expect(signIn()).toHaveLength(0);
  });
});

describe('translations of the hint', () => {
  it.each(languages)('%s has both texts and names the method', (language) => {
    const texts = JSON.parse(
      readFileSync(
        `libraries/react-shared-libraries/src/translation/locales/${language}/translation.json`,
        'utf8'
      )
    );
    for (const key of ['last_sign_in_method', 'last_sign_in_new_account']) {
      expect(texts[key], key).toContain('{{method}}');
    }
  });
});
