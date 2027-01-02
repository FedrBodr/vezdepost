// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetch = vi.hoisted(() => vi.fn());
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetch,
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: any) => <a {...props}>{children}</a>,
}));

import { ForgotReturn } from './forgot-return';

// vitest compiles JSX of the page and its inputs to React.createElement
vi.stubGlobal('React', React);

const submit = async (answer: unknown) => {
  fetch.mockResolvedValue({ json: async () => answer });
  render(<ForgotReturn token="aaa.bbb.ccc" />);
  for (const name of ['Password', 'Repeat Password']) {
    fireEvent.change(screen.getByPlaceholderText(name), {
      target: { value: 'secret-2' },
    });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));
};

describe('the page of a password link', () => {
  beforeEach(() => {
    cleanup();
    fetch.mockReset();
  });

  it('leads to sign-in when nobody is signed in here', async () => {
    await submit({ reset: true });
    await screen.findByText(/We successfully reset your password/);
    expect(
      screen.getByRole('link', { name: 'Go back to login' }).getAttribute('href')
    ).toBe('/auth/login');
  });

  it('leads back to the app when this account is open here', async () => {
    await submit({ reset: true, account: 'current' });
    await screen.findByText(/Sign in again on your other devices/);
    expect(
      screen.getByRole('link', { name: 'Back to the app' }).getAttribute('href')
    ).toBe('/');
    expect(screen.queryByText('Go back to login')).toBeNull();
  });

  it('tells when another account is open here', async () => {
    await submit({ reset: true, account: 'other' });
    await screen.findByText(/You are signed in to another account here/);
    expect(
      screen
        .getByRole('link', { name: 'Sign out and sign in again' })
        .getAttribute('href')
    ).toBe('/auth/logout');
  });

  it('keeps the form and explains when the link is refused', async () => {
    await submit({ reset: false });
    await screen.findByText(/Your password reset link has expired/);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Change Password' })
        .disabled
    ).toBe(false);
    expect(screen.queryByText(/We successfully reset/)).toBeNull();
  });
});
