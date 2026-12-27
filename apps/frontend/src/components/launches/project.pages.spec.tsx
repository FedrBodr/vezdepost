// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import React, { FC } from 'react';
import { SWRConfig, useSWRConfig } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  channels: [] as any[],
  fetch: vi.fn(),
  sent: vi.fn(),
  disableXAnalytics: false,
}));

vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (key: string, fallback: string) => fallback || key,
}));
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => state.fetch,
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({ disableXAnalytics: state.disableXAnalytics }),
}));
vi.mock('@gitroom/react/toaster/toaster', () => ({
  useToaster: () => ({ show: vi.fn() }),
}));
vi.mock('@gitroom/react/helpers/delete.dialog', () => ({
  deleteDialog: async () => true,
}));
vi.mock('@gitroom/react/helpers/image.with.fallback', () => ({
  default: (): any => null,
}));
vi.mock('@gitroom/react/helpers/safe.image', () => ({ default: (): any => null }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/agents',
  useParams: () => ({ id: 'new' }),
}));
vi.mock('@copilotkit/react-core', () => ({
  CopilotKit: ({ children }: any) => <>{children}</>,
  useCopilotAction: vi.fn(),
  useCopilotReadable: vi.fn(),
  useCopilotMessagesContext: () => ({ messages: [] as any[], setMessages: vi.fn() }),
}));
// the chat is only its input here, it sends a fixed text
vi.mock('@copilotkit/react-ui', () => ({
  CopilotChat: ({ Input }: any) => <Input onSend={state.sent} />,
}));
vi.mock('@gitroom/frontend/components/agents/agent.input', () => ({
  Input: ({ onSend }: any) => (
    <button type="button" onClick={() => onSend('Hello')}>
      send
    </button>
  ),
}));
vi.mock('@copilotkit/runtime-client-gql', () => ({ TextMessage: class {} }));
vi.mock('@copilotkit/react-textarea', () => ({ CopilotTextarea: (): any => null }));
vi.mock('@gitroom/frontend/components/launches/launches.component', () => ({
  SVGLine: (): any => null,
}));
vi.mock('@gitroom/frontend/components/media/media.component', () => ({
  MultiMediaComponent: (): any => null,
}));
vi.mock('@gitroom/frontend/components/new-launch/add.edit.modal', () => ({
  AddEditModal: (): any => null,
}));
vi.mock(
  '@gitroom/frontend/components/launches/helpers/use.existing.data',
  () => ({ ExistingDataContextProvider: (): any => null })
);
vi.mock(
  '@gitroom/frontend/components/launches/helpers/use.move.to.integration',
  () => ({ useMoveToIntegrationListener: vi.fn() })
);
vi.mock('@gitroom/frontend/components/layout/new-modal', () => ({
  useModals: () => ({ openModal: vi.fn(), closeAll: vi.fn() }),
}));
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => ({}),
}));
vi.mock(
  '@gitroom/frontend/components/platform-analytics/render.analytics',
  () => ({
    RenderAnalytics: ({ integration }: any) => (
      <div data-testid="opened">{integration.id}</div>
    ),
  })
);
vi.mock('@gitroom/frontend/components/plugs/plug', async () => {
  const { usePlugs } = await import(
    '@gitroom/frontend/components/plugs/plugs.context'
  );
  return {
    Plug: () => <div data-testid="opened">{usePlugs().providerId}</div>,
  };
});

import { Agent } from '@gitroom/frontend/components/agents/agent';
import { AgentChat } from '@gitroom/frontend/components/agents/agent.chat';
import { AddOrEditWebhook as AutopostForm } from '@gitroom/frontend/components/autopost/autopost';
import { PickPlatforms } from '@gitroom/frontend/components/launches/helpers/pick.platform.component';
import { PlatformAnalytics } from '@gitroom/frontend/components/platform-analytics/platform.analytics';
import { Plugs } from '@gitroom/frontend/components/plugs/plugs';
import { AddOrEditWebhook as WebhookForm } from '@gitroom/frontend/components/webhooks/webhooks';

// the shared inputs and the loader do not import React
vi.stubGlobal('React', React);

const channel = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `Channel ${id}`,
  identifier: 'vk',
  picture: '/a.jpg',
  type: 'social',
  disabled: false,
  inBetweenSteps: false,
  refreshNeeded: false,
  analytics: true,
  customer: null as any,
  ...overrides,
});
const alpha = { id: 'p1', name: 'Alpha' };
const beta = { id: 'p2', name: 'Beta' };

const show = (children: React.ReactNode, cache = new Map()) =>
  render(
    <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );

const titles = () =>
  screen
    .queryAllByRole('button')
    .filter((p) => p.hasAttribute('aria-expanded'))
    .map((p) => p.textContent);

const opened = () => screen.getByTestId('opened').textContent;

beforeEach(() => {
  cleanup();
  localStorage.clear();
  state.sent.mockClear();
  state.disableXAnalytics = false;
  // The server order differs from the order on the screen
  state.channels = [
    channel('free'),
    channel('b', { customer: beta }),
    channel('a', { customer: alpha }),
  ];
  state.fetch.mockImplementation(async (path: string) => ({
    json: async () => {
      if (path === '/integrations/list') {
        return { integrations: state.channels };
      }
      if (path === '/integrations/plug/list') {
        return { plugs: [{ identifier: 'vk' }, { identifier: 'x' }] };
      }
      return { threads: [] as any[] };
    },
  }));
});

describe.each([
  ['analytics', PlatformAnalytics],
  ['plugs', Plugs],
] as [string, FC][])('channels by project in %s', (_name, Page) => {
  it('groups the channels and opens the first one on the screen', async () => {
    show(<Page />);
    await screen.findByText('Channel a');
    expect(titles()).toEqual(['Alpha1', 'Beta1', 'No project1']);
    expect(opened()).toBe('a');
  });

  it('opens the data of the channel that was clicked', async () => {
    show(<Page />);
    for (const id of ['b', 'free', 'a']) {
      fireEvent.click(await screen.findByText(`Channel ${id}`));
      await waitFor(() => expect(opened()).toBe(id));
    }
  });

  it('keeps the channel open when the list changes', async () => {
    let reload: () => Promise<any>;
    const Reload = (): any => {
      const { mutate } = useSWRConfig();
      reload = () => mutate('/integrations/list');
      return null;
    };
    show(
      <>
        <Page />
        <Reload />
      </>
    );
    fireEvent.click(await screen.findByText('Channel b'));
    await waitFor(() => expect(opened()).toBe('b'));

    state.channels = [channel('new', { customer: alpha }), ...state.channels];
    await act(async () => reload());
    await screen.findByText('Channel new');
    expect(opened()).toBe('b');

    // a channel that is gone falls back to the first one
    state.channels = [channel('free')];
    await act(async () => reload());
    expect(opened()).toBe('free');
  });

  it('keeps the project of the open channel open', async () => {
    // closed in the calendar, "Alpha" before the groups were kept by id
    localStorage.setItem('Alpha_isOpen', '0');
    localStorage.setItem('project_p2_isOpen', '0');
    const expanded = () =>
      screen
        .getAllByRole('button')
        .filter((p) => p.hasAttribute('aria-expanded'))
        .map((p) => p.getAttribute('aria-expanded'));
    show(<Page />);
    await screen.findByText('Channel a');
    expect(opened()).toBe('a');
    expect(expanded()).toEqual(['true', 'false', 'true']);

    // its title does not hide it and does not change what is saved
    fireEvent.click(screen.getByRole('button', { name: /Alpha/ }));
    expect(expanded()).toEqual(['true', 'false', 'true']);
    expect(localStorage.getItem('project_p1_isOpen')).toBeNull();

    // the other projects open and close as before
    fireEvent.click(screen.getByRole('button', { name: /Beta/ }));
    expect(expanded()).toEqual(['true', 'true', 'true']);

    // the saved state is back when the channel is in another project
    fireEvent.click(screen.getByText('Channel b'));
    await waitFor(() => expect(opened()).toBe('b'));
    expect(expanded()).toEqual(['false', 'true', 'true']);
  });

  it('shows a plain list without projects', async () => {
    state.channels = [channel('free')];
    show(<Page />);
    await screen.findByText('Channel free');
    expect(titles()).toEqual([]);
  });
});

describe('analytics channels', () => {
  it('leaves out channels without analytics and X when it is disabled', async () => {
    state.disableXAnalytics = true;
    state.channels = [
      channel('a'),
      channel('none', { analytics: false }),
      channel('x', { identifier: 'x' }),
    ];
    show(<PlatformAnalytics />);
    await screen.findByText('Channel a');
    expect(screen.queryByText('Channel none')).toBeNull();
    expect(screen.queryByText('Channel x')).toBeNull();
  });
});

describe('agent', () => {
  it('groups the channels and tells the chat the project of each one', async () => {
    show(
      <Agent>
        <AgentChat />
      </Agent>
    );
    fireEvent.click(await screen.findByText('Channel a'));
    fireEvent.click(screen.getByText('Channel free'));
    expect(titles()).toEqual(['Alpha1', 'Beta1', 'No project1']);

    fireEvent.click(screen.getByRole('button', { name: 'send' }));
    const message = state.sent.mock.calls[0][0];
    const channels = JSON.parse(message.match(/platforms: (\[.*\])/)[1]);
    expect(channels.map((p: any) => [p.id, p.project])).toEqual([
      ['a', 'Alpha'],
      ['free', undefined],
    ]);
  });
});

describe('PickPlatforms', () => {
  const pick = (singleSelect: boolean, onChange = vi.fn()) => {
    show(
      <PickPlatforms
        integrations={state.channels}
        selectedIntegrations={[state.channels[1]]}
        onChange={onChange}
        singleSelect={singleSelect}
        toolTip={true}
        isMain={true}
      />
    );
    return onChange;
  };
  const icon = (id: string) =>
    document.querySelector(`[data-tooltip-content="Channel ${id}"] > div`)!;

  it('groups the channels, a click adds the right one', async () => {
    const onChange = pick(false);
    expect(titles()).toEqual(['Alpha1', 'Beta1', 'No project1']);
    fireEvent.click(icon('a'));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange.mock.calls[0][0].map((p: any) => p.id)).toEqual(['b', 'a']);
  });

  it('shows every group at first, also one closed on another page', () => {
    localStorage.setItem('project_p2_isOpen', '0');
    pick(false);
    fireEvent.click(screen.getByRole('button', { name: /Alpha/ }));
    expect(
      screen
        .getAllByRole('button')
        .map((p) => p.getAttribute('aria-expanded'))
    ).toEqual(['false', 'true', 'true']);
    expect(localStorage.getItem('project_p1_isOpen')).toBeNull();
  });

  it('stays one list for a single selection', () => {
    pick(true);
    expect(titles()).toEqual([]);
    expect(screen.getByText('Channel fr...')).toBeTruthy();
  });
});

describe('one cache for every page', () => {
  it('shows the channels after a move from page to page', async () => {
    const cache = new Map();
    const agent = show(<Agent>chat</Agent>, cache);
    await screen.findByText('Channel a');
    agent.unmount();

    const forms = [
      <AutopostForm
        key="autopost"
        reload={vi.fn()}
        data={{ integrations: '[{"id":"a"}]' }}
      />,
      <WebhookForm
        key="webhook"
        reload={vi.fn()}
        data={{ integrations: [{ integration: { id: 'a' } }] }}
      />,
    ];
    for (const form of forms) {
      const { unmount } = show(form, cache);
      await waitFor(() =>
        expect(titles()).toEqual(['Alpha1', 'Beta1', 'No project1'])
      );
      unmount();
    }

    state.channels = [...state.channels, channel('no', { analytics: false })];
    const analytics = show(<PlatformAnalytics />, cache);
    await screen.findByText('Channel a');
    analytics.unmount();
    show(<Plugs />, cache);
    expect(await screen.findByText('Channel no')).toBeTruthy();
  });
});
