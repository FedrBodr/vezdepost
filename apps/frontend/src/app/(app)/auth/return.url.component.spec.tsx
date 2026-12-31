// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ReturnUrlComponent from '@gitroom/frontend/app/(app)/auth/return.url.component';
import LayoutContext from '@gitroom/frontend/components/layout/layout.context';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';

const nav = vi.hoisted(() => ({ search: '' }));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock('posthog-js/react', () => ({
  usePostHog: () => ({ reset: vi.fn() }),
}));
vi.mock('@gitroom/react/helpers/delete.dialog', () => ({
  deleteDialog: vi.fn(),
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({
    backendUrl: 'http://localhost:3000',
    isGeneral: true,
    isSecured: true,
  }),
}));

let went: string[] = [];

const navigationWindow = () => ({
  location: {
    origin: 'https://app.vezdepost.ru',
    protocol: 'https:',
    pathname: '/auth/login',
    get href() {
      return 'https://app.vezdepost.ru/auth/login';
    },
    set href(value: string) {
      went.push(value);
    },
    reload: () => {
      went.push('RELOAD');
    },
  },
});

const SignInButton = () => {
  const fetch = useFetch();
  return (
    <button onClick={() => fetch('/auth/login', { method: 'POST' })}>
      Sign in
    </button>
  );
};

// opens a sign-in page with these query params
const visit = (search: string) => {
  nav.search = search;
  render(<ReturnUrlComponent />);
  cleanup();
};

// signs in, the server answers with this header; returns where the browser went
const signIn = async (header: string) => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(new Response('{}', { headers: { [header]: 'true' } }))
  );
  const { getByText } = render(
    <LayoutContext>
      <SignInButton />
    </LayoutContext>
  );
  await act(async () => {
    fireEvent.click(getByText('Sign in'));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  return went;
};

const link = (value: string) => `returnUrl=${encodeURIComponent(value)}`;

const consent =
  'https://app.vezdepost.ru/oauth/authorize?client_id=a&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb&state=x';

// "http" is in every value: the old check stored anything that had it
const outside = [
  'https://evil.example/http',
  '//evil.example/http',
  '/\\evil.example/http',
  'javascript:alert("http")',
  'java\nscript:alert("http")',
  'data:text/html,http',
  'blob:https://app.vezdepost.ru/x',
  'https://app.vezdepost.ru@evil.example/',
  'https://app.vezdepost.ru.evil.example/',
  'http://app.vezdepost.ru/',
  'https:\\\\evil.example',
  'https%3A%2F%2Fevil.example/http',
];

describe('return address after sign-in', () => {
  beforeEach(() => {
    went = [];
    localStorage.clear();
    vi.stubGlobal('React', React);
    vi.stubGlobal('window', navigationWindow());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each(['reload', 'onboarding'])(
    'returns to the stored page on %s',
    async (header) => {
      visit(link(consent));
      expect(await signIn(header)).toEqual([consent]);
      expect(localStorage.getItem('returnUrl')).toBeNull();
    }
  );

  it('keeps the page through a sign-in service', async () => {
    visit(link(consent));
    visit('provider=GOOGLE&code=1&state=login-1');
    expect(await signIn('reload')).toEqual([consent]);
  });

  it.each([
    ['reload', 'RELOAD'],
    ['onboarding', '/launches?onboarding=true'],
  ])('ignores an unsupported stored value on %s', async (header, expected) => {
    localStorage.setItem('returnUrl', 'settings');
    expect(await signIn(header)).toEqual([expected]);
    expect(localStorage.getItem('returnUrl')).toBeNull();
  });

  it.each(outside)('does not store %j', async (value) => {
    visit(link(value));
    expect(localStorage.getItem('returnUrl')).toBeNull();
    expect(await signIn('reload')).toEqual(['RELOAD']);
  });

  it.each(outside)('does not follow a stored %j', async (value) => {
    localStorage.setItem('returnUrl', value);
    expect(await signIn('reload')).toEqual(['RELOAD']);
  });
});
