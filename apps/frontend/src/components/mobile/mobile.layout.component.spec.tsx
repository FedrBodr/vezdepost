// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const { named, wrapper } = vi.hoisted(() => ({
  named: (name: string) => (props: any) =>
    <i data-testid={name} data-phone={String(!!props.phone)} />,
  wrapper: ({ children }: any) => <>{children}</>,
}));
vi.mock('@gitroom/frontend/components/mobile/use.mobile.user', () => ({
  useMobileUser: () => ({ data: { id: 'user-1' }, mutate: vi.fn() }),
}));
vi.mock('@gitroom/frontend/components/layout/use.personal.streak', () => ({
  useUserTimezoneSync: vi.fn(),
}));
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  ContextWrapper: wrapper,
}));
vi.mock('@gitroom/react/helpers/mantine.wrapper', () => ({
  MantineWrapper: wrapper,
}));
vi.mock('@gitroom/frontend/components/mobile/mobile.composer', () => ({
  MobileComposerProvider: wrapper,
}));
vi.mock('@gitroom/react/toaster/toaster', () => ({
  Toaster: named('toaster'),
}));
vi.mock('@gitroom/frontend/components/layout/continue.provider', () => ({
  ContinueProvider: named('continue'),
}));
vi.mock('@gitroom/frontend/components/new-layout/logo', () => ({
  Logo: named('logo'),
}));
vi.mock('@gitroom/frontend/components/mobile/mobile.tab.bar', () => ({
  MobileTabBar: named('tabs'),
}));
vi.mock('@gitroom/frontend/components/mobile/desktop.version.link', () => ({
  DesktopVersionLink: named('desktop'),
}));
vi.mock('@gitroom/frontend/components/layout/source.code.link', () => ({
  SourceCodeLink: named('source'),
}));
vi.mock('@gitroom/frontend/components/mobile/mobile.query.notice', () => ({
  MobileQueryNotice: named('notice'),
}));
vi.mock('@gitroom/frontend/components/layout/authenticated.app.opened', () => ({
  AuthenticatedAppOpened: named('opened'),
}));
vi.mock('@gitroom/frontend/components/layout/team.invite', () => ({
  TeamInvite: named('team-invite'),
}));

import { MobileLayoutComponent } from './mobile.layout.component';

// vitest compiles JSX of the page to React.createElement
vi.stubGlobal('React', React);
afterEach(cleanup);

it('shows an invite to a team as on a phone', () => {
  render(<MobileLayoutComponent>page</MobileLayoutComponent>);
  expect(screen.getByTestId('team-invite').dataset.phone).toBe('true');
});
