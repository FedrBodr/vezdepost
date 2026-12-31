// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SWRConfig } from 'swr';

vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => async () => ({
    json: async () => [
      { id: 'org-1', name: 'Моя' },
      { id: 'org-2', name: 'Организация с очень длинным названием' },
    ],
  }),
}));
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => ({ orgId: 'org-1', tier: { current: 'PRO' } }),
}));

import { OrganizationSelector } from './organization.selector';

const listOf = async (asOpenSelect?: boolean) => {
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <OrganizationSelector asOpenSelect={asOpenSelect} />
    </SWRConfig>
  );
  const name = await screen.findByText(/Организация с очень длинным/);
  return name.parentElement!.className.split(/\s+/);
};

afterEach(cleanup);

describe('the list of organizations', () => {
  it('is pinned to the edges of a phone screen and to the icon elsewhere', async () => {
    const classes = await listOf();
    // the bar clips an absolute list that is wider than the space on its left
    expect(classes).toEqual(
      expect.arrayContaining(['fixed', 'start-[12px]', 'end-[12px]'])
    );
    expect(classes).toEqual(
      expect.arrayContaining([
        'sm:absolute',
        'sm:start-auto',
        'sm:end-0',
        'sm:top-[100%]',
        'sm:w-max',
        'sm:max-w-[400px]',
      ])
    );
  });

  it('stays in the page when it is the whole screen', async () => {
    const classes = await listOf(true);
    expect(classes).toContain('!relative');
    expect(classes).not.toContain('fixed');
    expect(classes).not.toContain('start-[12px]');
  });
});
