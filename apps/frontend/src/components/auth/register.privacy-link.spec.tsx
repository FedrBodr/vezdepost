// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { variables } = vi.hoisted(() => ({
  variables: { isGeneral: true } as Record<string, unknown>,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => variables,
}));
vi.mock('@gitroom/helpers/utils/use.fire.events', () => ({
  useFireEvents: () => vi.fn(),
}));
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => vi.fn(),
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

import { Register } from './register';

// vitest compiles JSX of the page and its inputs to React.createElement
vi.stubGlobal('React', React);

const privacyLink = () => {
  render(<Register />);
  return screen.getByRole('link', { name: 'Privacy Policy' });
};

afterEach(() => {
  cleanup();
  delete variables.privacyPolicyUrl;
});

describe('privacy policy link of the sign-up form', () => {
  it('opens the configured policy', () => {
    variables.privacyPolicyUrl = 'https://example.test/policy';
    expect(privacyLink().getAttribute('href')).toBe(
      'https://example.test/policy'
    );
  });

  it.each([undefined, ''])(
    'opens the Vezdepost policy while the setting is %j',
    (value) => {
      variables.privacyPolicyUrl = value;
      const link = privacyLink();
      expect(link.getAttribute('href')).toBe('https://vezdepost.ru/privacy');
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    }
  );

  it('reads the setting when the page is served', () => {
    expect(
      readFileSync(
        join(process.cwd(), 'apps/frontend/src/app/(app)/layout.tsx'),
        'utf8'
      )
    ).toContain("privacyPolicyUrl={process.env.PRIVACY_POLICY_URL || ''}");
  });
});
