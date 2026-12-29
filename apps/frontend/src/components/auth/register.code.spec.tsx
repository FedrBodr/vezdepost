// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { query, fetch } = vi.hoisted(() => ({
  query: { value: '' },
  fetch: vi.fn(() => new Promise(() => {})),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(query.value),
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
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@gitroom/frontend/components/auth/providers/wallet.provider', () => ({
  default: (): any => null,
}));
vi.mock(
  '@gitroom/frontend/components/auth/providers/farcaster.provider',
  () => ({ FarcasterProvider: (): any => null })
);
vi.mock('@gitroom/frontend/components/layout/loading', () => ({
  LoadingComponent: () => <div data-testid="loading" />,
}));

import { Register } from './register';

// vitest compiles JSX of the page and its inputs to React.createElement
vi.stubGlobal('React', React);

afterEach(() => {
  cleanup();
  fetch.mockClear();
});

describe('registration opened with a code in the address', () => {
  it('shows the usual form when no sign-in service is named', () => {
    query.value = 'utm_source=google&code=1';
    render(<Register />);

    expect(screen.queryByTestId('loading')).toBeNull();
    // the password is asked only when no service vouches for the person
    expect(document.querySelector('input[name="password"]')).not.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('still waits for the service named in the address', () => {
    query.value = 'provider=google&code=1';
    render(<Register />);

    expect(screen.queryByTestId('loading')).not.toBeNull();
    expect(fetch).toHaveBeenCalledWith(
      '/auth/oauth/GOOGLE/exists',
      expect.objectContaining({ method: 'POST' })
    );
  });
});
