'use client';

import { useCallback, useMemo, useState } from 'react';
import useSWR from 'swr';
import { groupBy, orderBy } from 'lodash';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';

// "customer" in the database and the API is a "project" in the interface.
// Channels without one share this id: in the filters, the API and the storage.
export const NO_PROJECT = 'none';

export interface Project {
  id: string;
  name: string;
}

export interface ProjectGroup<T> extends Project {
  values: T[];
}

export const useProjects = () => {
  const fetch = useFetch();

  const load = useCallback(async (path: string): Promise<Project[]> => {
    const projects = await (await fetch(path)).json();
    return Array.isArray(projects) ? projects : [];
  }, []);

  return useSWR('/integrations/customers', load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    revalidateOnMount: true,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
    fallbackData: [],
  });
};

// Projects by name, the channels without a project last. The order of the
// channels inside a project is the order they came in. Pass "projects" to also
// get the ones that have no channels yet.
export const useProjectGroups = <
  T extends { customer?: { id?: string; name?: string } | null }
>(
  integrations: T[],
  projects?: Project[]
): ProjectGroup<T>[] => {
  return useMemo(() => {
    const byProject = groupBy(
      integrations,
      (p) => p.customer?.id || NO_PROJECT
    );
    const names = new Map<string, string>();
    for (const { customer } of integrations) {
      if (customer?.id) {
        names.set(customer.id, customer.name || '');
      }
    }
    for (const project of projects || []) {
      names.set(project.id, project.name);
    }

    const groups = orderBy(
      [...names].map(([id, name]) => ({
        id,
        name,
        values: byProject[id] || [],
      })),
      [(p) => p.name.toLowerCase(), 'id']
    );

    return byProject[NO_PROJECT]
      ? [...groups, { id: NO_PROJECT, name: '', values: byProject[NO_PROJECT] }]
      : groups;
  }, [integrations, projects]);
};

// Open or closed is remembered on this device, for every page at once. The
// second key is the one the groups used before they were kept by id.
export const useProjectOpen = (project: Project) => {
  const [isOpen, setIsOpen] = useState(
    () =>
      (localStorage.getItem(`project_${project.id}_isOpen`) ||
        (project.name && localStorage.getItem(`${project.name}_isOpen`)) ||
        '1') !== '0'
  );

  const toggle = useCallback(() => {
    localStorage.setItem(`project_${project.id}_isOpen`, isOpen ? '0' : '1');
    setIsOpen(!isOpen);
  }, [isOpen, project.id]);

  return { isOpen, toggle };
};
