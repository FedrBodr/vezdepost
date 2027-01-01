// @vitest-environment jsdom
import React, { FC, PropsWithChildren } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SWRConfig } from 'swr';
import i18next from '@gitroom/react/translation/i18next';
import { AddProviderComponent } from './add.provider.component';

const mocks = vi.hoisted(() => ({ availability: vi.fn() }));

vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => async (url: string) =>
    url === '/integrations/availability'
      ? mocks.availability()
      : { ok: true, json: async () => ({ available: false }) },
}));
vi.mock('@gitroom/frontend/components/layout/new-modal', () => ({
  useModals: () => ({ openModal: vi.fn(), closeAll: vi.fn() }),
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({
    isGeneral: false,
    extensionId: undefined as string | undefined,
  }),
}));
vi.mock('@gitroom/react/toaster/toaster', () => ({
  useToaster: () => ({ show: vi.fn() }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('./channel-connect.analytics', () => ({
  useChannelConnectAnalytics: () => ({}),
}));

const Wrapper: FC<PropsWithChildren> = ({ children }) => (
  <SWRConfig
    value={{ provider: () => new Map(), shouldRetryOnError: false }}
  >
    {children}
  </SWRConfig>
);

const renderPicker = (invite = false) =>
  render(
    <AddProviderComponent
      invite={invite}
      social={['youtube', 'telegram'].map((identifier) => ({
        identifier,
        name: identifier,
        canConnect: true,
        isExternal: false,
        isWeb3: false,
      }))}
      article={[]}
    />,
    { wrapper: Wrapper }
  );

describe('networks closed for the organization', () => {
  beforeEach(async () => {
    mocks.availability.mockReset();
    await i18next.changeLanguage('en');
  });
  afterEach(() => cleanup());

  it('offers to request them, the other networks stay connectable', async () => {
    mocks.availability.mockResolvedValue({
      json: async () => ({ unavailable: ['youtube'] }),
    });

    renderPicker();

    await waitFor(() => expect(screen.getAllByText('Request')).toHaveLength(1));
    // closed networks go last
    expect(
      screen.getByText('telegram').compareDocumentPosition(
        screen.getByText('youtube')
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('leaves them out of an invite', async () => {
    mocks.availability.mockResolvedValue({
      json: async () => ({ unavailable: ['youtube'] }),
    });

    renderPicker(true);

    await waitFor(() => expect(screen.queryByText('youtube')).toBeNull());
    expect(screen.getByText('telegram')).not.toBeNull();
  });

  it.each([
    ['the request fails', () => Promise.reject(new Error('offline'))],
    [
      'the server answers with an error',
      () =>
        Promise.resolve({
          json: async () => ({ statusCode: 500, message: 'Internal' }),
        }),
    ],
    [
      'the list is not a list',
      () => Promise.resolve({ json: async () => ({ unavailable: 'youtube' }) }),
    ],
  ])('follows the catalogue when %s', async (_name, answer) => {
    mocks.availability.mockImplementation(answer);

    renderPicker();

    await waitFor(() => expect(mocks.availability).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('Request')).toBeNull();
    expect(screen.getByText('youtube')).not.toBeNull();
    expect(screen.getByText('telegram')).not.toBeNull();
  });
});
