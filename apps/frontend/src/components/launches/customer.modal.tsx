'use client';

import React, { FC, FormEvent, useCallback, useState } from 'react';
import clsx from 'clsx';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { Integration } from '@prisma/client';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Button } from '@gitroom/react/form/button';
import { Input } from '@gitroom/react/form/input';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  NO_PROJECT,
  Project,
  useProjects,
} from '@gitroom/frontend/components/launches/helpers/use.projects';
import { useProjectName } from '@gitroom/frontend/components/launches/project.group';

// Creates a project, or renames the one it gets
export const ProjectNameForm: FC<{
  project?: Project;
  onSave: (project: Project) => Promise<void> | void;
}> = (props) => {
  const { project, onSave } = props;
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const [name, setName] = useState(project?.name || '');
  const [loading, setLoading] = useState(false);
  const save = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (loading) {
        return;
      }
      setLoading(true);
      try {
        const response = await fetch(
          project
            ? `/integrations/customers/${project.id}`
            : '/integrations/customers',
          {
            method: project ? 'PUT' : 'POST',
            body: JSON.stringify({ name: name.trim() }),
          }
        );
        if (!response.ok) {
          // the length is limited by the field, a 400 is a name that is taken
          toaster.show(
            response.status === 400
              ? t(
                  'project_name_exists',
                  'A project with this name already exists'
                )
              : t('project_save_error', 'Could not save the project'),
            'warning'
          );
          return;
        }
        const id = project?.id || (await response.json()).id;
        await onSave({ id, name: name.trim() });
      } catch (err) {
        toaster.show(
          t('project_save_error', 'Could not save the project'),
          'warning'
        );
      } finally {
        setLoading(false);
      }
    },
    [name, project, onSave, loading, t]
  );
  return (
    <form onSubmit={save}>
      <Input
        name="name"
        disableForm={true}
        autoFocus={true}
        autoComplete="off"
        maxLength={100}
        label={t('project_name', 'Project name')}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Button
        type="submit"
        className="mt-[16px]"
        loading={loading}
        disabled={!name.trim()}
      >
        {t('save', 'Save')}
      </Button>
    </form>
  );
};

export const CustomerModal: FC<{
  integration: Integration & {
    customer?: {
      id: string;
      name: string;
    };
  };
  onClose: () => void;
}> = (props) => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const { onClose, integration } = props;
  const modal = useModals();
  const projectName = useProjectName();
  const { data: projects, mutate } = useProjects();
  const [create, setCreate] = useState(false);
  const [loading, setLoading] = useState(false);
  const current = integration.customer?.id || NO_PROJECT;

  const moveToProject = useCallback(
    async (project: Project) => {
      setLoading(true);
      const response = await fetch(`/integrations/${integration.id}/group`, {
        method: 'PUT',
        body: JSON.stringify({
          group: project.id === NO_PROJECT ? '' : project.id,
        }),
      }).catch(() => undefined);
      mutate();
      if (!response?.ok) {
        setLoading(false);
        setCreate(false);
        toaster.show(
          t('project_save_error', 'Could not save the project'),
          'warning'
        );
        return;
      }
      modal.closeAll();
      onClose();
    },
    [integration.id, onClose, mutate, t]
  );

  if (create) {
    return <ProjectNameForm onSave={moveToProject} />;
  }

  return (
    <div className="flex flex-col gap-[16px]">
      <div className="flex flex-col gap-[4px] max-h-[400px] overflow-y-auto scrollbar scrollbar-thumb-fifth scrollbar-track-newBgColor">
        {[...(projects || []), { id: NO_PROJECT, name: '' }].map((project) => (
          <button
            key={project.id}
            type="button"
            aria-pressed={project.id === current}
            disabled={loading || project.id === current}
            onClick={() => moveToProject(project)}
            className={clsx(
              'shrink-0 min-h-[42px] px-[16px] rounded-[8px] text-[14px] text-start truncate',
              project.id === current
                ? 'text-textItemFocused bg-boxFocused'
                : 'hover:bg-boxHover'
            )}
          >
            {projectName(project)}
          </button>
        ))}
      </div>
      <Button disabled={loading} onClick={() => setCreate(true)}>
        {t('project_create', 'Create project')}
      </Button>
    </div>
  );
};
