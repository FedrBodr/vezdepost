// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18next from '@gitroom/react/translation/i18next';
import { CustomFieldsInstructions } from './custom-fields-instructions';
import { AddProviderComponent } from './add.provider.component';

const providerMocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  openModal: vi.fn(),
  postMessage: vi.fn(),
  analyticsFailed: vi.fn(),
}));

vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => providerMocks.fetch,
}));

vi.mock('@gitroom/frontend/components/layout/new-modal', () => ({
  useModals: () => ({
    openModal: providerMocks.openModal,
    closeAll: vi.fn(),
    closeCurrent: vi.fn(),
  }),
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
  useChannelConnectAnalytics: () => ({
    resetTerminal: vi.fn(),
    clicked: vi.fn(),
    started: vi.fn(),
    failed: providerMocks.analyticsFailed,
    completed: vi.fn(),
  }),
}));

describe('CustomFieldsInstructions', () => {
  beforeEach(async () => {
    cleanup();
    providerMocks.fetch.mockReset();
    providerMocks.openModal.mockReset();
    providerMocks.postMessage.mockReset();
    await i18next.changeLanguage('en');
  });

  it('starts a collapsible guide closed and reveals its content', () => {
    const instructions = {
      collapsible: true,
      summary: 'Show setup instructions',
      title: 'Before connecting',
      items: ['Create credentials', 'Paste credentials'],
      note: 'Keep credentials private.',
    };

    expect(
      renderToStaticMarkup(
        <CustomFieldsInstructions instructions={instructions} />
      )
    ).toContain('aria-expanded="false"');

    render(<CustomFieldsInstructions instructions={instructions} />);

    const disclosure = screen.getByRole('button', {
      name: instructions.summary,
    });
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(instructions.title)).toBeNull();

    fireEvent.click(disclosure);

    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(instructions.title)).not.toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    instructions.items.forEach((item) => {
      expect(screen.getByText(item)).not.toBeNull();
    });
    expect(screen.getByText(instructions.note)).not.toBeNull();
  });

  it('renders nothing when a provider has no instructions', () => {
    expect(
      renderToStaticMarkup(
        <CustomFieldsInstructions instructions={undefined} />
      )
    ).toBe('');
  });
});

describe('custom-field connection errors', () => {
  const message =
    'IP-адрес сервера 203.0.113.7 не внесён в белый список: добавьте его. Повторите';

  // the shared form inputs use the classic JSX runtime under vitest
  beforeEach(() => vi.stubGlobal('React', React));
  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
    providerMocks.openModal.mockReset();
    providerMocks.analyticsFailed.mockReset();
  });

  it.each([
    ['shows an error written for the user', { showToUser: true }, true],
    ['keeps every other error generic', {}, false],
  ])('%s', async (_name, mark, shown) => {
    providerMocks.fetch
      .mockReset()
      .mockImplementation(async (url: string) =>
        url.startsWith('/integrations/social-connect/')
          ? { ok: false, json: async () => ({ msg: message, ...mark }) }
          : { ok: true, json: async () => ({ url: 'connection-state' }) }
      );

    render(
      <AddProviderComponent
        invite={false}
        social={[
          {
            identifier: 'any-provider',
            name: 'Any provider',
            isExternal: false,
            isWeb3: false,
            customFields: [
              {
                key: 'token',
                label: 'Token',
                validation: '/\\S/',
                type: 'text',
                defaultValue: 'value',
              },
            ],
          },
        ]}
        article={[]}
      />
    );
    fireEvent.click(screen.getByText('Any provider'));
    await waitFor(() =>
      expect(providerMocks.openModal).toHaveBeenCalledTimes(1)
    );
    const form = render(providerMocks.openModal.mock.calls[0][0].children);
    fireEvent.submit(form.container.querySelector('form')!);
    await waitFor(() =>
      expect(providerMocks.openModal).toHaveBeenCalledTimes(2)
    );
    const dialog = render(providerMocks.openModal.mock.calls[1][0].children);

    expect(!!dialog.container.textContent?.includes(message)).toBe(shown);
    expect(providerMocks.fetch).toHaveBeenCalledWith(
      '/integrations/social-connect/any-provider',
      expect.anything()
    );
    const reported = providerMocks.analyticsFailed.mock.calls[0];
    expect(reported.slice(0, 2)).toEqual(['any-provider', 'start']);
    expect(reported[2]).not.toContain('203.0.113.7');
  });
});

describe('a channel that needs the browser extension', () => {
  beforeEach(() => vi.stubGlobal('React', React));
  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
    providerMocks.openModal.mockReset();
    providerMocks.analyticsFailed.mockReset();
  });

  it('says the extension is missing and offers no extension of Postiz', async () => {
    providerMocks.fetch.mockReset().mockResolvedValue({
      ok: true,
      json: async () => ({ url: 'connection-state' }),
    });
    render(
      <AddProviderComponent
        invite={false}
        social={[
          {
            identifier: 'skool',
            name: 'Skool',
            isExternal: false,
            isWeb3: false,
            isChromeExtension: true,
          },
        ]}
        article={[]}
      />
    );
    fireEvent.click(screen.getByText('Skool'));
    await waitFor(() =>
      expect(providerMocks.openModal).toHaveBeenCalledTimes(1)
    );
    render(providerMocks.openModal.mock.calls[0][0].children);
    fireEvent.click(
      screen.getByRole('button', { name: 'I understand, continue' })
    );
    await waitFor(() =>
      expect(providerMocks.openModal).toHaveBeenCalledTimes(2)
    );
    cleanup();

    render(providerMocks.openModal.mock.calls[1][0].children);
    expect(
      screen.getByText(/The browser extension is not installed/)
    ).not.toBeNull();
    expect(
      screen.getAllByRole('button').map((button) => button.textContent)
    ).toEqual(['Cancel']);
  });
});

describe('VK Group continue flow', () => {
  it('starts VK Group OAuth directly without opening custom fields', async () => {
    providerMocks.fetch.mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ url: 'https://oauth.example/vk' }),
    });
    Object.defineProperty(window, 'ReactNativeWebView', {
      configurable: true,
      value: { postMessage: providerMocks.postMessage },
    });

    render(
      <AddProviderComponent
        invite={false}
        isMobile
        social={[
          {
            identifier: 'vk-group',
            name: 'VK Group',
            isExternal: false,
            isWeb3: false,
          },
        ]}
        article={[]}
      />
    );

    expect(screen.queryByLabelText(/community.*key/i)).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();

    fireEvent.click(screen.getByText('VK Group'));

    await waitFor(() =>
      expect(providerMocks.fetch).toHaveBeenCalledWith(
        '/integrations/social/vk-group?externalUrl=undefined&redirectUrl=postiz%3A%2F%2Fintegrations'
      )
    );
    expect(providerMocks.openModal).not.toHaveBeenCalled();
    expect(providerMocks.postMessage).toHaveBeenCalledWith(
      JSON.stringify({
        type: 'open-external',
        url: 'https://oauth.example/vk',
      })
    );
  });

  it('contains no VK Group community-key onboarding source', () => {
    const source = readFileSync(
      'apps/frontend/src/components/launches/add.provider.component.tsx',
      'utf8'
    );

    expect(source).not.toContain('label_community_access_key');
    expect(source).not.toContain('vk_group_community_link_placeholder');
  });
});
