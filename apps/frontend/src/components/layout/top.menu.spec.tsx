// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({ isGeneral: true, billingEnabled: true }),
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => ({ orgId: 'org-1', role: 'SUPERADMIN', tier: 'PRO' }),
}));
vi.mock('@gitroom/frontend/components/layout/new-modal', () => ({
  useModals: () => ({ openModal: vi.fn() }),
}));
vi.mock('@gitroom/frontend/components/layout/agent.media.modal', () => ({
  AgentMediaModal: (): null => null,
}));
vi.mock('@gitroom/frontend/components/new-layout/menu-item', () => ({
  MenuItem: ({ label, path }: { label: string; path: string }) => (
    <a href={path}>{label}</a>
  ),
}));

import { TopMenu } from './top.menu';

vi.stubGlobal('React', React);
afterEach(cleanup);

describe('the menu with billing on', () => {
  it('has our billing page and no affiliate program of Postiz', () => {
    render(<TopMenu />);
    expect(screen.getByText('Billing').getAttribute('href')).toBe('/billing');
    expect(screen.queryByText('Affiliate')).toBeNull();
    expect(
      screen
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'))
        .filter((href) => /^https?:/.test(href!))
    ).toEqual([]);
  });
});
