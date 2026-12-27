'use client';

import React, { FC, Fragment, useCallback, useMemo, useState } from 'react';
import clsx from 'clsx';
import { useClickOutside } from '@mantine/hooks';
import {
  inProject,
  useCalendar,
} from '@gitroom/frontend/components/launches/calendar.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { Checkbox } from '@gitroom/react/form/checkbox';
import { FilterIcon } from '@gitroom/frontend/components/ui/icons';
import { Check } from '@gitroom/frontend/components/launches/tags.component';
import { IntegrationListRow } from '@gitroom/frontend/components/new-launch/picks.socials.component';
import {
  NO_PROJECT,
  useProjectGroups,
} from '@gitroom/frontend/components/launches/helpers/use.projects';
import { useProjectName } from '@gitroom/frontend/components/launches/project.group';

export const SelectChannels: FC<{
  list?: boolean;
}> = ({ list }) => {
  const { integrations, customer, selectedChannels, setSelectedChannels } =
    useCalendar();
  const t = useT();
  const projectName = useProjectName();
  const [pos, setPos] = useState<any>({});
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(() => {
    if (open) {
      setOpen(false);
    }
  });

  const channels = useMemo(
    () => integrations.filter(inProject(customer)),
    [integrations, customer]
  );
  const groups = useProjectGroups(channels);
  // a picked project is already named by the project filter
  const titled = !customer && groups.some((p) => p.id !== NO_PROJECT);

  const selectedIds = selectedChannels ?? channels.map((c) => c.id);
  const allSelected = channels.every((c) => selectedIds.includes(c.id));

  const openClose = useCallback(() => {
    if (open) {
      setOpen(false);
      return;
    }

    const { x, y, height } = ref.current?.getBoundingClientRect();
    setPos({ top: y + height, left: Math.min(x, window.innerWidth - 270) });
    setOpen(true);
  }, [open]);

  const toggleAll = useCallback(() => {
    setSelectedChannels(allSelected ? [] : null);
  }, [allSelected]);

  const toggle = useCallback(
    (id: string) => () => {
      const next = selectedIds.includes(id)
        ? selectedIds.filter((s) => s !== id)
        : [...selectedIds, id];
      setSelectedChannels(next.length === channels.length ? null : next);
    },
    [selectedIds, channels]
  );

  if (channels.length <= 1) {
    return null;
  }

  if (list) {
    // the projects are listed above the channels when there are any
    const hasProjects = integrations.some((i) => i.customer?.id);
    return (
      <div className="flex flex-col gap-[4px]">
        {hasProjects && (
          <div className="text-[14px] font-[600] text-textItemBlur">
            {t('channels', 'Channels')}
          </div>
        )}
        <div
          onClick={toggleAll}
          className="flex items-center gap-[12px] py-[8px] cursor-pointer select-none"
        >
          <div className="flex-1 text-[14px] font-[600]">
            {t('select_all', 'Select all')}
          </div>
          <Check onChange={() => {}} value={allSelected} />
        </div>
        {groups.map((group) => (
          <Fragment key={group.id}>
            {titled && (
              <div className="pt-[8px] text-[14px] font-[600] text-textItemBlur truncate">
                {projectName(group)}
              </div>
            )}
            {group.values.map((p) => (
              <IntegrationListRow
                key={p.id}
                integration={p}
                selected={selectedIds.includes(p.id)}
                onClick={toggle(p.id)}
              />
            ))}
          </Fragment>
        ))}
      </div>
    );
  }

  return (
    <div className="relative select-none z-[500]" ref={ref}>
      <div
        data-testid="channels-filter-button"
        data-tooltip-id="tooltip"
        data-tooltip-content={t('select_channels_tooltip', 'Select Channels')}
        onClick={openClose}
        className={clsx(
          'relative z-[20] cursor-pointer h-[42px] rounded-[8px] px-[12px] border flex items-center',
          open || !allSelected ? 'border-[#612BD3]' : 'border-newColColor'
        )}
      >
        <FilterIcon />
      </div>
      {open && (
        <div
          data-testid="channels-filter-menu"
          style={pos}
          className="flex flex-col fixed py-[12px] bg-newBgColorInner menu-shadow min-w-[250px] max-h-[320px] overflow-y-auto"
        >
          <div className="p-[12px] hover:bg-newBgColor text-[14px] font-[600] flex items-center">
            <Checkbox
              disableForm={true}
              checked={allSelected}
              onChange={toggleAll}
              label={t('select_all', 'Select all')}
            />
          </div>
          {groups.map((group) => (
            <Fragment key={group.id}>
              {titled && (
                <div className="px-[12px] pt-[8px] max-w-[250px] shrink-0 text-[12px] font-[600] text-textItemBlur truncate">
                  {projectName(group)}
                </div>
              )}
              {group.values.map((p) => (
                <div
                  key={p.id}
                  className="p-[12px] hover:bg-newBgColor text-[14px] font-[500] flex items-center gap-[10px]"
                >
                  <Checkbox
                    disableForm={true}
                    checked={selectedIds.includes(p.id)}
                    onChange={toggle(p.id)}
                  />
                  <img
                    className="w-[24px] h-[24px] rounded-full"
                    src={p.picture || '/no-picture.jpg'}
                    alt=""
                  />
                  <div className="truncate">{p.name}</div>
                </div>
              ))}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
};
