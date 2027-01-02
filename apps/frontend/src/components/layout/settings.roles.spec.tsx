// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { state, named } = vi.hoisted(() => ({
  state: { role: 'USER', query: '' },
  named: (name: string) => (): any => <i data-testid={name} />,
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(state.query),
}));
vi.mock('swr', () => ({ useSWRConfig: () => ({}) }));
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => async () => ({ json: async () => ({}) }),
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({ isGeneral: true }),
}));
vi.mock('@gitroom/react/toaster/toaster', () => ({
  useToaster: () => ({ show: vi.fn() }),
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@gitroom/frontend/components/layout/new-modal', () => ({
  useModals: () => ({}),
}));
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => ({
    role: state.role,
    tier: { current: 'ULTIMATE', public_api: true, team_members: true },
  }),
}));
vi.mock('@gitroom/frontend/components/media/media.component', () => ({
  showMediaBox: vi.fn(),
}));
vi.mock('@gitroom/frontend/components/launches/launches.component', () => ({
  SVGLine: (): any => null,
}));
vi.mock('@gitroom/frontend/components/layout/logout.component', () => ({
  LogoutComponent: (): any => null,
}));
vi.mock('@gitroom/frontend/components/settings/teams.component', () => ({
  TeamsComponent: named('teams'),
}));
vi.mock('@gitroom/frontend/components/public-api/public.component', () => ({
  PublicComponent: named('agents'),
}));
vi.mock('@gitroom/frontend/components/webhooks/webhooks', () => ({
  Webhooks: named('webhooks'),
}));
vi.mock('@gitroom/frontend/components/sets/sets', () => ({
  Sets: named('sets'),
}));
vi.mock('@gitroom/frontend/components/settings/signatures.component', () => ({
  SignaturesComponent: named('signatures'),
}));
vi.mock('@gitroom/frontend/components/autopost/autopost', () => ({
  Autopost: named('autopost'),
}));
vi.mock('@gitroom/frontend/components/settings/apps.component', () => ({
  AppsComponent: ({ canManageApps }: { canManageApps: boolean }) => (
    <i data-testid="apps" data-manage={String(canManageApps)} />
  ),
}));
vi.mock('@gitroom/frontend/components/third-parties/third-party.component', () => ({
  ThirdPartyComponent: named('third-party'),
}));
vi.mock('@gitroom/frontend/components/plugs/plugs', () => ({
  Plugs: named('plugs'),
}));
vi.mock('next/dynamic', () => ({ default: () => named('metric') }));
vi.mock('@gitroom/frontend/components/settings/authentication.component', () => ({
  default: named('authentication'),
}));
vi.mock('@gitroom/frontend/components/settings/email-notifications.component', () => ({
  default: named('emails'),
}));
vi.mock('@gitroom/frontend/components/settings/shortlink-preference.component', () => ({
  default: named('shortlink'),
}));
vi.mock('@gitroom/frontend/components/settings/delete-account.component', () => ({
  default: named('delete-account'),
}));

import { SettingsPopup } from './settings.component';

// vitest compiles JSX of the page to React.createElement
vi.stubGlobal('React', React);

const open = (role: string, query = '') => {
  Object.assign(state, { role, query });
  render(<SettingsPopup />);
};

afterEach(cleanup);

describe('settings by role', () => {
  it('leaves out what only an admin can do for a member', () => {
    open('USER');
    for (const label of ['Teams', 'Agents']) {
      expect(screen.queryByText(label), label).toBeNull();
    }
    expect(screen.queryByTestId('shortlink')).toBeNull();
    // what belongs to the person stays
    for (const own of ['authentication', 'metric', 'emails', 'delete-account']) {
      expect(screen.getByTestId(own), own).toBeTruthy();
    }
    expect(screen.getByText('Plugs')).toBeTruthy();
  });

  it.each(['teams', 'agents'])(
    'opens the general settings when a member follows a link to %s',
    (tab) => {
      open('USER', `tab=${tab}`);
      expect(screen.queryByTestId(tab)).toBeNull();
      expect(screen.getByTestId('authentication')).toBeTruthy();
    }
  );

  it('offers a member only the approved apps', () => {
    open('USER', 'tab=apps');
    expect(screen.getByTestId('apps').dataset.manage).toBe('false');
  });

  it.each(['ADMIN', 'SUPERADMIN'])('shows everything to %s', (role) => {
    open(role);
    expect(screen.getByText('Teams')).toBeTruthy();
    expect(screen.getByText('Agents')).toBeTruthy();
    expect(screen.getByTestId('shortlink')).toBeTruthy();
  });
});
