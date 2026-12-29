'use client';

import React, { FC, ReactNode } from 'react';
import clsx from 'clsx';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { DropdownArrowIcon } from '@gitroom/frontend/components/ui/icons';
import {
  NO_PROJECT,
  Project,
  useProjectOpen,
} from '@gitroom/frontend/components/launches/helpers/use.projects';

export const useProjectName = () => {
  const t = useT();
  return (project: Project) =>
    project.id === NO_PROJECT
      ? t('project_none', 'No project')
      : project.name;
};

// The title of a project with its channels below. "titled" is false when the
// account has no projects, the channels then look like a plain list.
export const ProjectGroupView: FC<{
  project: Project;
  count: ReactNode;
  titled: boolean;
  isOpen: boolean;
  toggle: () => void;
  // the 100px wide sidebar: the name goes to the tooltip
  collapsed?: boolean;
  // pages that show the channels as one horizontal strip on phones
  flatOnMobile?: boolean;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}> = ({
  project,
  count,
  titled,
  isOpen,
  toggle,
  collapsed,
  flatOnMobile,
  actions,
  className,
  children,
}) => {
  const projectName = useProjectName();
  const name = projectName(project);

  return (
    <div
      className={clsx(
        'flex flex-col gap-[12px]',
        flatOnMobile && 'mobile:contents'
      )}
    >
      {titled && (
        <div
          className={clsx(
            'group/project flex items-center gap-[5px] min-w-0',
            flatOnMobile && 'mobile:hidden'
          )}
        >
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={toggle}
            className="flex flex-1 min-w-0 items-center gap-[5px] text-start"
            {...(collapsed
              ? { 'data-tooltip-id': 'tooltip', 'data-tooltip-content': name }
              : {})}
          >
            <DropdownArrowIcon
              rotated={isOpen}
              className="shrink-0"
            />
            <span className="truncate text-[14px] font-[600]">{name}</span>
            {!collapsed && (
              <span className="shrink-0 whitespace-nowrap text-[12px] text-textItemBlur">
                {count}
              </span>
            )}
          </button>
          {!collapsed && actions}
        </div>
      )}
      <div
        className={clsx(
          className || 'flex flex-col gap-[12px]',
          titled && !isOpen && '!hidden',
          flatOnMobile && 'mobile:!contents'
        )}
      >
        {children}
      </div>
    </div>
  );
};

// The same group that remembers on this device whether it is open
export const ProjectGroup: FC<
  Omit<Parameters<typeof ProjectGroupView>[0], 'isOpen' | 'toggle'>
> = (props) => {
  const { isOpen, toggle } = useProjectOpen(props.project);
  return <ProjectGroupView {...props} isOpen={isOpen} toggle={toggle} />;
};
