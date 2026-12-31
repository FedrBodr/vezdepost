// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fireEvents = vi.hoisted(() => vi.fn());
vi.mock('@gitroom/helpers/utils/use.fire.events', () => ({
  useFireEvents: () => fireEvents,
}));
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => vi.fn(),
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@gitroom/frontend/components/auth/providers/wallet.provider', () => ({
  default: (): any => null,
}));
vi.mock(
  '@gitroom/frontend/components/auth/providers/farcaster.provider',
  () => ({ FarcasterProvider: (): any => null })
);
vi.mock('next/link', () => ({
  default: ({ children, onClick, ...props }: any) => (
    <a
      {...props}
      onClick={(event) => {
        onClick?.(event);
        event.preventDefault();
      }}
    >
      {children}
    </a>
  ),
}));

import { Login } from './login';

// vitest compiles JSX of the page and its inputs to React.createElement
vi.stubGlobal('React', React);

const openAs = (userAgent: string) => {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  render(<Login />);
};
const dataLayer = () => (window as any).dataLayer || [];

beforeEach(() => {
  cleanup();
  fireEvents.mockClear();
  delete (window as any).dataLayer;
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the sign-up link on the sign-in page', () => {
  it('reports the goal from a phone and still leads to registration', () => {
    openAs(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
    );
    const link = screen.getByRole('link', { name: 'Sign Up' });
    fireEvent.click(link);

    expect(link.getAttribute('href')).toBe('/auth');
    expect(fireEvents).toHaveBeenCalledWith('mobile_login_to_register');
    expect(dataLayer()).toEqual([{ event: 'mobile_login_to_register' }]);
  });

  it('reports nothing from a computer', () => {
    openAs(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
    );
    fireEvent.click(screen.getByRole('link', { name: 'Sign Up' }));

    expect(fireEvents).not.toHaveBeenCalled();
    expect(dataLayer()).toEqual([]);
  });
});
