// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import React, { FC } from 'react';
import { SWRConfig } from 'swr';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const requests = vi.hoisted(() => [] as string[]);
const modal = vi.hoisted(() => ({
  openModal: vi.fn(),
  closeAll: vi.fn(),
}));

vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@gitroom/helpers/utils/custom.fetch', () => {
  const fetch = async (path: string) => {
    requests.push(path);
    const body = path.startsWith('/posts/find-slot')
      ? { date: '2026-12-27T10:00:00' }
      : path.startsWith('/posts')
      ? { posts: [], comments: [], total: 0 }
      : path === '/sets'
      ? []
      : {};
    return { json: async () => body };
  };
  return { useFetch: () => fetch };
});
vi.mock('@gitroom/frontend/components/layout/new-modal', () => ({
  useModals: () => modal,
}));
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => ({ tier: { ai: true } }),
}));
vi.mock('@gitroom/frontend/components/new-launch/add.edit.modal', () => ({
  AddEditModal: (): null => null,
}));
vi.mock('@gitroom/frontend/components/launches/add.provider.component', () => ({
  useAddProvider: () => vi.fn(),
}));

// the shared form components do not import React themselves
vi.stubGlobal('React', React);

import { CalendarWeekProvider, useCalendar } from './calendar.context';
import { Calendar } from './calendar';
import { Filters } from './filters';
import { NewPost } from './new.post';

const channel = (id: string, name: string, time: number, customer?: any) =>
  ({
    id,
    name,
    identifier: name,
    picture: `/${id}.png`,
    time: [{ time }],
    customer: customer || null,
  } as any);

const beta = { id: 'p2', name: 'Beta' };
const alpha = { id: 'p1', name: 'Alpha' };
const channels = [
  channel('a', 'VK two', 60, beta),
  channel('b', 'VK free', 120),
  channel('c', 'VK one', 180, alpha),
  channel('d', 'TG one', 240, alpha),
];

let calendar: ReturnType<typeof useCalendar>;
const Probe = (): null => {
  calendar = useCalendar();
  return null;
};

const App: FC<{ integrations: any[] }> = ({ integrations }) => (
  <SWRConfig value={{ provider: () => new Map() }}>
    <DndProvider backend={HTML5Backend}>
      <CalendarWeekProvider integrations={integrations}>
        <Probe />
        <Filters />
        <NewPost />
        <div data-testid="calendar">
          <Calendar />
        </div>
      </CalendarWeekProvider>
    </DndProvider>
  </SWRConfig>
);

const show = async (integrations = channels) => {
  const view = render(<App integrations={integrations} />);
  await act(async () => {});
  return view;
};

const cookie = () =>
  document.cookie
    .split('; ')
    .find((p) => p.startsWith('calendar-project='))
    ?.split('=')[1];
const setCookie = (value: string) => {
  document.cookie = `calendar-project=${value}; path=/`;
};
const postRequests = () => requests.filter((p) => p.startsWith('/posts?'));
const lastCustomer = () =>
  new URLSearchParams(postRequests().at(-1)!.split('?')[1]).get('customer');

const projectButton = () => screen.getByTestId('project-filter');
const pick = async (name: string) => {
  fireEvent.click(within(projectButton()).getByTestId('project-filter-button'));
  const menu = screen.getByTestId('project-filter-menu');
  await act(async () => {
    fireEvent.click(within(menu).getByText(name));
  });
};

beforeEach(() => {
  cleanup();
  requests.length = 0;
  modal.openModal.mockReset();
  document.cookie = 'calendar-project=; path=/; max-age=0';
  document.cookie = 'calendar-display=week; path=/';
  window.history.replaceState(null, '', '/launches');
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as any;
});

describe('calendar project filter', () => {
  it('offers all projects, every project and no project', async () => {
    await show();
    fireEvent.click(screen.getByTestId('project-filter-button'));
    const menu = screen.getByTestId('project-filter-menu');
    expect(
      [...menu.querySelectorAll('[data-project]')].map((p) => p.textContent)
    ).toEqual(['All projects', 'Alpha', 'Beta', 'No project']);
  });

  it('is hidden when the account has no projects', async () => {
    await show([channels[1], channel('e', 'TG free', 60)]);
    expect(screen.queryByTestId('project-filter')).toBeNull();
  });

  it('picks a project, names it on the button and remembers it', async () => {
    await show();
    await pick('Alpha');
    expect(calendar.customer).toBe('p1');
    expect(projectButton().textContent).toContain('Alpha');
    expect(cookie()).toBe('p1');
    expect(window.location.search).toContain('customer=p1');
    expect(lastCustomer()).toBe('p1');
  });

  it('goes back to all projects', async () => {
    setCookie('p1');
    await show();
    expect(calendar.customer).toBe('p1');
    await pick('All projects');
    expect(calendar.customer).toBeNull();
    expect(projectButton().textContent).toContain('All projects');
    expect(cookie()).toBeFalsy();
    expect(window.location.search).not.toContain('customer');
    expect(lastCustomer()).toBe('');
  });

  it('does not reload when all projects is picked again', async () => {
    await show();
    const before = window.location.search;
    await pick('All projects');
    // setFilters clears the posts, the same request would not bring them back
    expect(window.location.search).toBe(before);
  });

  it('asks for the channels without a project as "none"', async () => {
    await show();
    await pick('No project');
    expect(lastCustomer()).toBe('none');
    expect(projectButton().textContent).toContain('No project');
  });

  it('prefers the address over the cookie', async () => {
    setCookie('p2');
    window.history.replaceState(null, '', '/launches?customer=p1');
    await show();
    expect(calendar.customer).toBe('p1');
  });

  it('never asks for a project that is not there and forgets it', async () => {
    setCookie('gone');
    await show();
    expect(calendar.customer).toBeNull();
    expect(postRequests().every((p) => p.includes('customer=&'))).toBe(true);
    expect(cookie()).toBeFalsy();
  });

  it('resets when the picked project disappears', async () => {
    window.history.replaceState(null, '', '/launches?customer=p2&added=vk');
    const { rerender } = await show();
    expect(calendar.customer).toBe('p2');
    const without = [channel('a', 'VK two', 60), ...channels.slice(1)];
    await act(async () => rerender(<App integrations={without} />));
    expect(calendar.customer).toBeNull();
    expect(window.location.search).toBe('?added=vk');
    // the filter does not come back together with the project
    await act(async () => rerender(<App integrations={channels} />));
    expect(calendar.customer).toBeNull();
  });

  it('resets "no project" when the last project is gone', async () => {
    setCookie('none');
    await show([channels[1], channel('e', 'TG free', 60)]);
    expect(calendar.customer).toBeNull();
  });

  it('keeps the saved project while there are no channels to check it', async () => {
    setCookie('p1');
    await show([]);
    expect(calendar.customer).toBeNull();
    expect(cookie()).toBe('p1');
  });

  it('groups the channels by project until a project is picked', async () => {
    await show();
    const open = () => {
      fireEvent.click(screen.getByTestId('channels-filter-button'));
      return screen.getByTestId('channels-filter-menu').textContent;
    };
    expect(open()).toBe(
      'Select allAlphaVK oneTG oneBetaVK twoNo projectVK free'
    );
    fireEvent.click(screen.getByTestId('channels-filter-button'));
    await pick('Alpha');
    expect(open()).toBe('Select allVK oneTG one');
  });

  it('marks the phone filter button when only a project is picked', async () => {
    await show();
    const button = screen.getByTestId('mobile-filter-button');
    expect(button.className).not.toContain('text-[#612BD3]');
    await pick('Alpha');
    expect(button.className).toContain('text-[#612BD3]');
  });

  it('offers the same choice in the phone sheet', async () => {
    await show();
    fireEvent.click(screen.getByTestId('mobile-filter-button'));
    // the names in the filter come before the same names above the channels
    await act(async () => {
      fireEvent.click(screen.getAllByText('Beta')[0]);
    });
    expect(calendar.customer).toBe('p2');
    await act(async () => {
      fireEvent.click(screen.getAllByText('All projects').at(-1)!);
    });
    expect(calendar.customer).toBeNull();
  });

  it('gives the project to the new post', async () => {
    setCookie('none');
    await show();
    fireEvent.click(screen.getByText('Create Post'));
    await waitFor(() => expect(modal.openModal).toHaveBeenCalled());
    expect(modal.openModal.mock.calls[0][0].children.props.project).toBe(
      'none'
    );
  });
});

describe('day view', () => {
  // two days ahead, so that no slot has passed and all of them show the channels
  const ahead = new Date(Date.now() + 48 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);
  const slots = () =>
    [
      ...new Set(
        [...screen.getByTestId('calendar').querySelectorAll('img')]
          .map((p) => p.getAttribute('alt')!)
          .filter(Boolean)
      ),
    ].sort();

  beforeEach(() => {
    window.history.replaceState(
      null,
      '',
      `/launches?display=day&startDate=${ahead}&endDate=${ahead}`
    );
  });

  it('shows the slots of the picked project only', async () => {
    await show();
    expect(slots()).toEqual(['TG one', 'VK free', 'VK one', 'VK two']);
    await pick('Alpha');
    expect(slots()).toEqual(['TG one', 'VK one']);
    await pick('No project');
    expect(slots()).toEqual(['VK free']);
  });

  it('gives the project to a post created from a slot', async () => {
    await show();
    await pick('Alpha');
    fireEvent.click(
      screen.getByTestId('calendar').querySelector('img[alt="VK one"]')!
    );
    await waitFor(() => expect(modal.openModal).toHaveBeenCalled());
    const { props } = modal.openModal.mock.calls[0][0].children;
    expect(props.project).toBe('p1');
    expect(props.integrations.map((p: any) => p.id)).toEqual(['c']);
  });

  it('shows the slots of the picked channels only', async () => {
    await show();
    await act(async () => calendar.setSelectedChannels(['a', 'c']));
    expect(slots()).toEqual(['VK one', 'VK two']);
  });
});
