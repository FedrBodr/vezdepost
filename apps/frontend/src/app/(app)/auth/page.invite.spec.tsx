// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { cookieJar, internalFetch } = vi.hoisted(() => ({
  cookieJar: new Map<string, string>(),
  internalFetch: vi.fn(),
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined,
  }),
}));
vi.mock('@gitroom/helpers/utils/internal.fetch', () => ({ internalFetch }));
vi.mock('@gitroom/frontend/components/auth/register', () => ({
  Register: () => <form data-testid="register" />,
}));
vi.mock('@gitroom/frontend/components/auth/login.with.oidc', () => ({
  LoginWithOidc: (): null => null,
}));
vi.mock('@gitroom/react/translation/get.translation.service.backend', () => ({
  getT: async () => (_key: string, fallback: string) => fallback,
}));

import Auth from './page';

vi.stubGlobal('React', React);

const open = async (register: boolean) => {
  internalFetch.mockResolvedValue({ json: async () => ({ register }) });
  render(await Auth({ searchParams: Promise.resolve({}) as any }));
};

beforeEach(() => {
  cookieJar.clear();
  internalFetch.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('sign-up page', () => {
  it('asks the backend with the invite when registration is closed', async () => {
    vi.stubEnv('DISABLE_REGISTRATION', 'true');
    cookieJar.set('org', 'invite.token; auth=x');
    await open(true);

    expect(internalFetch).toHaveBeenCalledWith('/auth/can-register', {
      headers: { cookie: 'org=invite.token%3B%20auth%3Dx' },
    });
    expect(screen.getByTestId('register')).toBeTruthy();
  });

  it('stays closed without an invite', async () => {
    vi.stubEnv('DISABLE_REGISTRATION', 'true');
    await open(false);

    expect(internalFetch).toHaveBeenCalledWith('/auth/can-register', {});
    expect(screen.queryByTestId('register')).toBeNull();
    expect(screen.getByText(/Registration is disabled/)).toBeTruthy();
  });

  it('opens without asking while registration is not closed', async () => {
    vi.stubEnv('DISABLE_REGISTRATION', '');
    await open(false);

    expect(internalFetch).not.toHaveBeenCalled();
    expect(screen.getByTestId('register')).toBeTruthy();
  });
});
