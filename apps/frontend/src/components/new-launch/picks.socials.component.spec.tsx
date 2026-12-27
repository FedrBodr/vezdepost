// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const existing = vi.hoisted(() => ({ data: {} as any }));

vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock(
  '@gitroom/frontend/components/launches/helpers/use.existing.data',
  () => ({ useExistingData: () => existing.data })
);
vi.mock('@gitroom/react/helpers/safe.image', () => ({
  default: (): null => null,
}));
vi.mock('@gitroom/react/helpers/image.with.fallback', () => ({
  default: (): null => null,
}));
vi.mock('@gitroom/frontend/components/launches/tags.component', () => ({
  Check: ({ value }: { value: boolean }) => (
    <input type="checkbox" readOnly checked={value} />
  ),
}));

import { PicksSocialsComponent } from './picks.socials.component';
import { useLaunchStore } from './store';

const alpha = { id: 'p1', name: 'Alpha' };
const beta = { id: 'p2', name: 'Beta' };
const channel = (id: string, customer: any, more = {}) =>
  ({
    id,
    name: id,
    identifier: 'vk',
    inBetweenSteps: false,
    disabled: false,
    customer,
    ...more,
  } as any);

const channels = [
  channel('vk-beta', beta),
  channel('vk-alpha', alpha),
  channel('tg-alpha', alpha),
  channel('alpha-disabled', alpha, { disabled: true }),
  channel('alpha-unfinished', alpha, { inBetweenSteps: true }),
  channel('vk-free', null),
];

const selected = () =>
  useLaunchStore.getState().selectedIntegrations.map((p) => p.integration.id);
const title = (name: string) =>
  screen.getByRole('button', { name: new RegExp(`^${name}`) });
const titles = () =>
  screen
    .getAllByRole('button')
    .filter((p) => p.hasAttribute('aria-expanded'))
    .map((p) => p.textContent);
const opened = () =>
  screen
    .getAllByRole('button', { expanded: true })
    .map((p) => p.querySelector('span')!.textContent);

beforeEach(() => {
  cleanup();
  localStorage.clear();
  existing.data = {};
  useLaunchStore.getState().reset();
  useLaunchStore.setState({ integrations: channels });
});

describe.each([true, false])('channels of the editor, list: %s', (list) => {
  it('groups the available channels by project and counts the selected', () => {
    useLaunchStore.getState().addOrRemoveSelectedIntegration(channels[1], {});
    render(<PicksSocialsComponent toolTip={true} list={list} />);
    expect(titles()).toEqual(['Alpha1 / 2', 'Beta0 / 1', 'No project0 / 1']);
    expect(opened()).toEqual(['Alpha', 'Beta', 'No project']);
  });

  it('has no titles without projects', () => {
    useLaunchStore.setState({ integrations: [channels[5]] });
    render(<PicksSocialsComponent toolTip={true} list={list} />);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('selects the available channels of a project, the picked ones keep their settings', () => {
    const { addOrRemoveSelectedIntegration } = useLaunchStore.getState();
    addOrRemoveSelectedIntegration(channels[0], { type: 'beta' });
    addOrRemoveSelectedIntegration(channels[1], { type: 'alpha' });
    const before = useLaunchStore.getState().selectedIntegrations;

    render(<PicksSocialsComponent list={list} />);
    fireEvent.click(screen.getAllByText('Select all')[0]);

    expect(selected()).toEqual(['vk-beta', 'vk-alpha', 'tg-alpha']);
    const after = useLaunchStore.getState().selectedIntegrations;
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
  });

  it('unselects only the channels of the project', () => {
    const { addOrRemoveSelectedIntegration } = useLaunchStore.getState();
    addOrRemoveSelectedIntegration(channels[5], {});
    addOrRemoveSelectedIntegration(channels[1], {});
    addOrRemoveSelectedIntegration(channels[2], {});

    render(<PicksSocialsComponent list={list} />);
    fireEvent.click(screen.getAllByText('Unselect all')[0]);

    expect(selected()).toEqual(['vk-free']);
  });

  it('opens only the project of the calendar and selects nothing', () => {
    render(<PicksSocialsComponent list={list} project="p2" />);
    expect(opened()).toEqual(['Beta']);
    expect(selected()).toEqual([]);

    fireEvent.click(title('Alpha'));
    expect(opened()).toEqual(['Alpha', 'Beta']);
    fireEvent.click(title('Beta'));
    expect(opened()).toEqual(['Alpha']);
    // only for this editor, the device does not remember it
    expect(localStorage.length).toBe(0);
  });

  it('also opens a project with a channel that is already selected', () => {
    useLaunchStore.getState().addOrRemoveSelectedIntegration(channels[1], {});
    render(<PicksSocialsComponent list={list} project="p2" />);
    expect(opened()).toEqual(['Alpha', 'Beta']);

    // unselecting it does not fold the project under the cursor
    fireEvent.click(screen.getAllByText('Select all')[0]);
    fireEvent.click(screen.getAllByText('Unselect all')[0]);
    expect(selected()).toEqual([]);
    expect(opened()).toEqual(['Alpha', 'Beta']);

    fireEvent.click(title('Alpha'));
    expect(opened()).toEqual(['Beta']);
  });

  it('opens a folded project when all of it is selected', () => {
    render(<PicksSocialsComponent list={list} />);
    fireEvent.click(title('Alpha'));
    expect(opened()).toEqual(['Beta', 'No project']);

    fireEvent.click(screen.getAllByText('Select all')[0]);
    expect(selected()).toEqual(['vk-alpha', 'tg-alpha']);
    expect(opened()).toEqual(['Alpha', 'Beta', 'No project']);
  });

  it('opens the channels without a project', () => {
    render(<PicksSocialsComponent list={list} project="none" />);
    expect(opened()).toEqual(['No project']);
  });

  it('opens everything when the project has no channels here', () => {
    render(<PicksSocialsComponent list={list} project="deleted" />);
    expect(opened()).toEqual(['Alpha', 'Beta', 'No project']);
  });

  it('keeps the channels of an existing post', () => {
    existing.data = {
      integration: 'vk-alpha',
      siblings: [{ integration: 'vk-beta' }],
    };
    useLaunchStore.getState().addOrRemoveSelectedIntegration(channels[1], {});
    render(<PicksSocialsComponent toolTip={true} list={list} project="p2" />);
    expect(opened()).toEqual(['Alpha', 'Beta']);
    expect(screen.queryByText('Select all')).toBeNull();
    expect(screen.queryByText('Unselect all')).toBeNull();
  });
});

describe('unselecting a channel', () => {
  it('does not fold its project', () => {
    useLaunchStore.getState().addOrRemoveSelectedIntegration(channels[1], {});
    render(<PicksSocialsComponent list={true} project="p2" />);
    fireEvent.click(screen.getByText('vk-alpha'));
    expect(selected()).toEqual([]);
    expect(opened()).toEqual(['Alpha', 'Beta']);
  });
});

describe('channel tooltip', () => {
  it('names the project, to tell two channels of one network apart', () => {
    const { container } = render(<PicksSocialsComponent toolTip={true} />);
    expect(
      [...container.querySelectorAll('[data-tooltip-content]')].map((p) =>
        p.getAttribute('data-tooltip-content')
      )
    ).toEqual([
      'vk-alpha · Alpha',
      'tg-alpha · Alpha',
      'vk-beta · Beta',
      'vk-free',
    ]);
  });
});
