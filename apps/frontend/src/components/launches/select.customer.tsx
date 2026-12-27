'use client';

import React, { FC, useCallback, useMemo, useState } from 'react';
import { Integrations } from '@gitroom/frontend/components/launches/calendar.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import clsx from 'clsx';
import { useClickOutside } from '@mantine/hooks';
import { useLaunchStore } from '@gitroom/frontend/components/new-launch/store';
import { useShallow } from 'zustand/react/shallow';
import { DropdownArrowIcon } from '@gitroom/frontend/components/ui/icons';
import {
  NO_PROJECT,
  useProjectGroups,
} from '@gitroom/frontend/components/launches/helpers/use.projects';
import { useProjectName } from '@gitroom/frontend/components/launches/project.group';

// "customer" is a project in the interface, an empty value is all of them
export const SelectCustomer: FC<{
  onChange: (value: string) => void;
  integrations: Integrations[];
  customer?: string;
  list?: boolean;
}> = (props) => {
  const { onChange, integrations, customer, list } = props;
  const { setCurrent } = useLaunchStore(
    useShallow((state) => ({
      setCurrent: state.setCurrent,
    }))
  );
  const t = useT();
  const projectName = useProjectName();
  const groups = useProjectGroups(integrations);
  const [pos, setPos] = useState<any>({});
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(() => {
    if (open) {
      setOpen(false);
    }
  });

  const openClose = useCallback(() => {
    if (open) {
      setOpen(false);
      return;
    }

    const { x, y, height } = ref.current?.getBoundingClientRect();
    setPos({ top: y + height, left: Math.min(x, window.innerWidth - 270) });
    setOpen(true);
  }, [open]);

  const selectCustomer = useCallback(
    (id: string) => () => {
      onChange(id);
      setOpen(false);
      setCurrent('global');
    },
    [onChange]
  );

  const options = useMemo(
    () => [
      { id: '', name: t('projects_all', 'All projects') },
      ...groups.map((p) => ({ id: p.id, name: projectName(p) })),
    ],
    [groups, t]
  );

  if (!groups.some((p) => p.id !== NO_PROJECT)) {
    return null;
  }

  const current = options.find((p) => p.id === (customer || '')) || options[0];

  if (list) {
    return (
      <div className="flex flex-col gap-[8px] pb-[16px]">
        <div className="text-[14px] font-[600] text-textItemBlur">
          {t('projects', 'Projects')}
        </div>
        {options.map((p) => {
          const selected = current.id === p.id;
          return (
            <div
              onClick={selectCustomer(p.id)}
              key={p.id}
              className="min-h-[48px] flex items-center justify-between gap-[12px] cursor-pointer select-none"
            >
              <div className="text-[14px] font-[600] truncate">{p.name}</div>
              <div
                className={clsx(
                  'w-[24px] h-[24px] min-w-[24px] rounded-full border-[1.5px] flex justify-center items-center',
                  selected ? 'border-[#FC69FF]' : 'border-newTextColor/20'
                )}
              >
                {selected && (
                  <div className="w-[12px] h-[12px] rounded-full bg-[#FC69FF]" />
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className="relative select-none z-[500]"
      ref={ref}
      data-testid="project-filter"
    >
      <div
        data-testid="project-filter-button"
        data-tooltip-id="tooltip"
        data-tooltip-content={t(
          'project_filter_tooltip',
          'Show the posts of one project'
        )}
        onClick={openClose}
        className={clsx(
          'relative z-[20] cursor-pointer h-[42px] rounded-[8px] pl-[16px] pr-[12px] gap-[8px] border flex items-center',
          open || current.id ? 'border-[#612BD3]' : 'border-newColColor'
        )}
      >
        <div className="text-[14px] font-[500] truncate max-w-[160px]">
          {current.name}
        </div>
        <div>
          <DropdownArrowIcon rotated={open} />
        </div>
      </div>
      {open && (
        <div
          data-testid="project-filter-menu"
          style={pos}
          className="flex flex-col fixed py-[12px] bg-newBgColorInner menu-shadow w-[250px] max-h-[320px] overflow-y-auto"
        >
          <div className="text-[14px] font-[600] px-[12px] mb-[5px]">
            {t('projects', 'Projects')}
          </div>
          {options.map((p) => (
            <div
              data-project={p.id}
              onClick={selectCustomer(p.id)}
              key={p.id}
              className={clsx(
                'px-[12px] hover:bg-newBgColor text-[14px] font-[500] h-[32px] shrink-0 flex items-center cursor-pointer',
                current.id === p.id && 'text-textItemFocused bg-boxFocused'
              )}
            >
              <div className="truncate">{p.name}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
