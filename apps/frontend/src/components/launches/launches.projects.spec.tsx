// @vitest-environment jsdom
import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import React from 'react';
import { SWRConfig } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock, toast, confirmDelete, cookies } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  toast: vi.fn(),
  confirmDelete: vi.fn(),
  cookies: {} as Record<string, string>,
}));

vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetchMock,
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@gitroom/react/toaster/toaster', () => ({
  useToaster: () => ({ show: toast }),
}));
vi.mock('@gitroom/react/helpers/delete.dialog', () => ({
  deleteDialog: confirmDelete,
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({ billingEnabled: false }),
}));
vi.mock('@gitroom/react/helpers/image.with.fallback', () => ({
  default: (): null => null,
}));
vi.mock('@gitroom/react/helpers/safe.image', () => ({ default: (): null => null }));
vi.mock('@gitroom/react/translation/translated-label', () => ({
  TranslatedLabel: ({ label }: { label: string }) => <>{label}</>,
}));
vi.mock('@gitroom/helpers/utils/use.fire.events', () => ({
  useFireEvents: () => vi.fn(),
}));
vi.mock('react-use-cookie', () => ({
  default: (key: string, value: string) => [cookies[key] || value, vi.fn()],
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../layout/user.context', () => ({
  useUser: () => ({ totalChannels: 10 }),
}));
vi.mock('@gitroom/frontend/components/launches/add.provider.component', () => ({
  AddProviderButton: (): null => null,
  CustomVariables: (): null => null,
}));
vi.mock('@gitroom/frontend/components/onboarding/onboarding.guides', () => ({
  NoChannelsGuides: (): null => null,
}));
vi.mock('@gitroom/frontend/components/onboarding/onboarding', () => ({
  Onboarding: (): null => null,
}));
vi.mock('@gitroom/frontend/components/layout/check.payment', () => ({
  ChannelsAfterPayment: (): null => null,
}));
vi.mock('@gitroom/frontend/components/layout/loading', () => ({
  LoadingComponent: (): null => null,
}));
vi.mock('@gitroom/frontend/components/launches/calendar.context', () => ({
  CalendarWeekProvider: ({ children }: any) => <>{children}</>,
}));
vi.mock('@gitroom/frontend/components/launches/filters', () => ({
  Filters: (): null => null,
}));
vi.mock('@gitroom/frontend/components/launches/menu/menu', () => ({
  Menu: (): null => null,
}));
vi.mock('@gitroom/frontend/components/launches/new.post', () => ({
  NewPost: (): null => null,
}));
vi.mock('./calendar', () => ({ Calendar: (): null => null }));
vi.mock('./generator/generator', () => ({ GeneratorComponent: (): null => null }));

import { ModalManager } from '@gitroom/frontend/components/layout/new-modal';
import { CustomerModal } from './customer.modal';
import { LaunchesComponent } from './launches.component';

// The answers of the server, by the contract of the projects API
let projects: { id: string; name: string }[];
let channels: { id: string; name: string; customer: any }[];
let failGroup: boolean;

const answer = (status: number, body: any) => ({
  ok: status < 400,
  status,
  json: async () => body,
});

const server = async (path: string, options: any = {}) => {
  const body = options.body ? JSON.parse(options.body) : undefined;
  const taken = () =>
    projects.some((p) => p.name === body.name && !path.endsWith(p.id));

  if (path === '/integrations/list') {
    return answer(200, { integrations: channels });
  }
  if (path === '/integrations/customers' && !options.method) {
    return answer(200, projects);
  }
  if (path === '/integrations/customers') {
    if (taken()) {
      return answer(400, { statusCode: 400, message: 'exists' });
    }
    const project = { id: 'new', name: body.name };
    projects = [...projects, project];
    return answer(200, project);
  }
  if (path.startsWith('/integrations/customers/')) {
    const id = path.split('/').pop();
    if (options.method === 'DELETE') {
      projects = projects.filter((p) => p.id !== id);
      channels = channels.map((p) =>
        p.customer?.id === id ? { ...p, customer: null } : p
      );
      return answer(200, { id });
    }
    if (taken()) {
      return answer(400, { statusCode: 400, message: 'exists' });
    }
    projects = projects.map((p) => (p.id === id ? { ...p, ...body } : p));
    return answer(200, { id });
  }

  const id = path.split('/')[2];
  if (failGroup) {
    return answer(400, { statusCode: 400, message: 'no project' });
  }
  channels = channels.map((p) =>
    p.id === id
      ? { ...p, customer: projects.find((a) => a.id === body.group) || null }
      : p
  );
  return answer(200, { id });
};

const calls = (method: string) =>
  fetchMock.mock.calls
    .filter(([, options]) => options?.method === method)
    .map(([path, options]) => [
      path,
      options.body ? JSON.parse(options.body) : undefined,
    ]);

const wrap = (children: React.ReactNode) =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ModalManager>{children}</ModalManager>
    </SWRConfig>
  );

const open = async () => {
  wrap(<LaunchesComponent />);
  await screen.findByText('VK one');
};

const title = (name: RegExp) => screen.getByRole('button', { name });
const titles = () =>
  screen
    .getAllByRole('button')
    .filter((p) => p.hasAttribute('aria-expanded'))
    .map((p) => p.textContent);

const dragTo = async (channel: string, target: HTMLElement) => {
  const dataTransfer = {
    setData: vi.fn(),
    getData: vi.fn(),
    setDragImage: vi.fn(),
    types: [] as string[],
    files: [] as File[],
  };
  const fire = (type: 'dragStart' | 'dragEnter' | 'dragOver' | 'drop') => {
    const node =
      type === 'dragStart' ? screen.getByText(channel) : target;
    const event = createEvent[type](node, { dataTransfer });
    fireEvent(node, event);
  };
  fire('dragStart');
  // the backend publishes the source on the next tick
  await new Promise((resolve) => setTimeout(resolve, 5));
  fire('dragEnter');
  fire('dragOver');
  fire('drop');
  fireEvent.dragEnd(document.body);
};

// some of the shared components rely on the automatic JSX runtime
vi.stubGlobal('React', React);

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
  delete cookies.collapseMenu;
  failGroup = false;
  projects = [
    { id: 'p1', name: 'Alpha' },
    { id: 'p2', name: 'Beta' },
  ];
  channels = [
    { id: 'a', name: 'VK one', customer: { id: 'p1', name: 'Alpha' } },
    { id: 'b', name: 'VK two', customer: { id: 'p1', name: 'Alpha' } },
  ];
  fetchMock.mockImplementation(server);
});

describe('projects in the list of channels', () => {
  it('lists the empty projects and the empty "No project" group', async () => {
    await open();
    await waitFor(() =>
      expect(titles()).toEqual(['Alpha2', 'Beta0', 'No project0'])
    );
    expect(screen.getAllByText('Drag a channel here')).toHaveLength(2);
  });

  it('keeps the plain list when there are no projects', async () => {
    projects = [];
    channels = channels.map((p) => ({ ...p, customer: null }));
    await open();
    expect(screen.getByText('VK two')).toBeTruthy();
    expect(titles()).toEqual([]);
    expect(screen.queryByText('No project')).toBeNull();
  });

  it('offers no actions for "No project" and in the narrow sidebar', async () => {
    await open();
    await waitFor(() => expect(titles()).toHaveLength(3));
    expect(screen.getAllByLabelText('Rename project')).toHaveLength(2);
    expect(screen.getAllByLabelText('Delete project')).toHaveLength(2);

    cleanup();
    cookies.collapseMenu = '1';
    await open();
    await waitFor(() => expect(titles()).toHaveLength(3));
    expect(screen.queryByLabelText('Rename project')).toBeNull();
    expect(screen.queryByText('Drag a channel here')).toBeNull();
  });

  it('creates a project with a trimmed name', async () => {
    await open();
    fireEvent.click(screen.getByLabelText('Create project'));
    const dialog = await screen.findByRole('dialog');
    const save = within(dialog).getByRole('button', { name: 'Save' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox'), {
      target: { value: '  Gamma ' },
    });
    fireEvent.click(save);

    await waitFor(() => expect(titles()).toContain('Gamma0'));
    expect(calls('POST')).toEqual([
      ['/integrations/customers', { name: 'Gamma' }],
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toast).toHaveBeenCalledWith('Project saved', 'success');
  });

  it('keeps the window open when the name is taken', async () => {
    await open();
    fireEvent.click(screen.getByLabelText('Create project'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), {
      target: { value: 'Beta' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        'A project with this name already exists',
        'warning'
      )
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(toast).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByLabelText('Close dialog'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(titles()).toEqual(['Alpha2', 'Beta0', 'No project0']);
  });

  it('renames a project and keeps it closed', async () => {
    await open();
    fireEvent.click(title(/^Alpha/));
    fireEvent.click(screen.getAllByLabelText('Rename project')[0]);
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByRole('textbox') as HTMLInputElement;
    expect(input.value).toBe('Alpha');
    fireEvent.change(input, { target: { value: 'Omega' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(titles()).toContain('Omega2'));
    expect(calls('PUT')).toEqual([
      ['/integrations/customers/p1', { name: 'Omega' }],
    ]);
    expect(title(/^Omega/).getAttribute('aria-expanded')).toBe('false');
  });

  it('deletes a project only after the confirmation', async () => {
    confirmDelete.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await open();
    fireEvent.click(screen.getAllByLabelText('Delete project')[0]);
    await waitFor(() => expect(confirmDelete).toHaveBeenCalledOnce());
    expect(calls('DELETE')).toEqual([]);

    fireEvent.click(screen.getAllByLabelText('Delete project')[0]);
    await waitFor(() => expect(titles()).toEqual(['Beta0', 'No project2']));
    expect(calls('DELETE')).toEqual([
      ['/integrations/customers/p1', undefined],
    ]);
    expect(toast).toHaveBeenCalledWith('Project deleted', 'success');
  });

  it('moves a dragged channel at once, with the name of the project', async () => {
    await open();
    await waitFor(() => expect(titles()).toHaveLength(3));
    let release: () => void = () => {};
    fetchMock.mockImplementation(async (path: string, options: any) => {
      if (options?.method === 'PUT') {
        await new Promise<void>((resolve) => (release = resolve));
      }
      return server(path, options);
    });
    await dragTo('VK one', title(/^Beta/));

    await waitFor(() =>
      expect(titles()).toEqual(['Alpha1', 'Beta1', 'No project0'])
    );
    expect(calls('PUT')).toEqual([['/integrations/a/group', { group: 'p2' }]]);
    release();
  });

  it('does not lose the first move when a second channel is dragged', async () => {
    await open();
    await waitFor(() => expect(titles()).toHaveLength(3));
    await dragTo('VK one', title(/^Beta/));
    await waitFor(() => expect(titles()).toContain('Beta1'));
    await dragTo('VK two', title(/^Beta/));
    await waitFor(() =>
      expect(titles()).toEqual(['Alpha0', 'Beta2', 'No project0'])
    );
  });

  it('takes a channel out of its project with an empty group', async () => {
    await open();
    await waitFor(() => expect(titles()).toHaveLength(3));
    await dragTo('VK one', title(/^No project/));
    await waitFor(() =>
      expect(titles()).toEqual(['Alpha1', 'Beta0', 'No project1'])
    );
    expect(calls('PUT')).toEqual([['/integrations/a/group', { group: '' }]]);
  });

  it('ignores a drop on the same project', async () => {
    await open();
    await dragTo('VK one', title(/^Alpha/));
    expect(calls('PUT')).toEqual([]);
  });

  it('returns the channel when the server refuses the move', async () => {
    await open();
    await waitFor(() => expect(titles()).toHaveLength(3));
    failGroup = true;
    await dragTo('VK one', title(/^Beta/));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        'Could not save the project',
        'warning'
      )
    );
    await waitFor(() =>
      expect(titles()).toEqual(['Alpha2', 'Beta0', 'No project0'])
    );
  });
});

describe('project window of a channel', () => {
  const onClose = vi.fn();
  const openWindow = async () => {
    wrap(<CustomerModal integration={channels[0] as any} onClose={onClose} />);
    await screen.findByRole('button', { name: 'Beta' });
  };

  it('marks the project of the channel and moves it to another one', async () => {
    await openWindow();
    expect(title(/^Alpha/).getAttribute('aria-pressed')).toBe('true');
    // the two colors go together, one alone is white on white in the dark theme
    expect(title(/^Alpha/).className).toContain(
      'text-textItemFocused bg-boxFocused'
    );
    fireEvent.click(title(/^Beta/));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(calls('PUT')).toEqual([['/integrations/a/group', { group: 'p2' }]]);
  });

  it('removes the channel from the project', async () => {
    await openWindow();
    fireEvent.click(title(/^No project/));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(calls('PUT')).toEqual([['/integrations/a/group', { group: '' }]]);
  });

  it('creates a project and moves the channel to it', async () => {
    await openWindow();
    fireEvent.click(title(/^Create project/));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Gamma' },
    });
    fireEvent.click(title(/^Save/));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(calls('POST')).toEqual([
      ['/integrations/customers', { name: 'Gamma' }],
    ]);
    expect(calls('PUT')).toEqual([
      ['/integrations/a/group', { group: 'new' }],
    ]);
  });

  it('stays open when the channel could not be moved', async () => {
    failGroup = true;
    await openWindow();
    fireEvent.click(title(/^Beta/));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        'Could not save the project',
        'warning'
      )
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});
