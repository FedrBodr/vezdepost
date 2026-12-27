// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React, { FC } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));

import { ProjectGroup } from './project.group';
import { Project, useProjectGroups } from './helpers/use.projects';

const channels = [
  { id: 'a', name: 'VK two', customer: { id: 'p2', name: 'Beta' } },
  { id: 'b', name: 'VK free', customer: null as any },
  { id: 'c', name: 'VK one', customer: { id: 'p1', name: 'alpha' } },
];

const List: FC<{ items: typeof channels; projects?: Project[] }> = ({
  items,
  projects,
}) => {
  const groups = useProjectGroups(items, projects);
  return (
    <>
      {groups.map((group) => (
        <ProjectGroup
          key={group.id}
          project={group}
          count={group.values.length}
          titled={groups.some((p) => p.id !== 'none')}
        >
          {group.values.map((p) => (
            <div key={p.id}>{p.name}</div>
          ))}
        </ProjectGroup>
      ))}
    </>
  );
};

beforeEach(() => {
  cleanup();
  localStorage.clear();
});

const titles = () =>
  screen.queryAllByRole('button').map((p) => p.textContent);

describe('project groups', () => {
  it('sorts projects by name and keeps channels without a project last', () => {
    render(<List items={channels} />);
    expect(titles()).toEqual(['alpha1', 'Beta1', 'No project1']);
  });

  it('shows a plain list when there are no projects', () => {
    render(<List items={[channels[1]]} />);
    expect(titles()).toEqual([]);
    expect(screen.getByText('VK free')).toBeTruthy();
  });

  it('lists a project without channels', () => {
    render(<List items={channels} projects={[{ id: 'p3', name: 'Gamma' }]} />);
    expect(titles()).toContain('Gamma0');
  });

  it('remembers a closed project by id, also after a rename', () => {
    render(<List items={channels} />);
    fireEvent.click(screen.getByRole('button', { name: /alpha/ }));
    cleanup();
    render(
      <List
        items={[{ ...channels[2], customer: { id: 'p1', name: 'Renamed' } }]}
      />
    );
    expect(
      screen.getByRole('button', { name: /Renamed/ }).getAttribute(
        'aria-expanded'
      )
    ).toBe('false');
  });

  it('reads the state saved under the old key', () => {
    localStorage.setItem('Beta_isOpen', '0');
    render(<List items={channels} />);
    expect(
      screen.getByRole('button', { name: /Beta/ }).getAttribute('aria-expanded')
    ).toBe('false');
  });
});
