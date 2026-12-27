'use client';

import React, { FC, ReactNode, useState } from 'react';
import clsx from 'clsx';
import SafeImage from '@gitroom/react/helpers/safe.image';
import { useLaunchStore } from '@gitroom/frontend/components/new-launch/store';
import { useShallow } from 'zustand/react/shallow';
import { useExistingData } from '@gitroom/frontend/components/launches/helpers/use.existing.data';
import ImageWithFallback from '@gitroom/react/helpers/image.with.fallback';
import { Check } from '@gitroom/frontend/components/launches/tags.component';
import { Integrations } from '@gitroom/frontend/components/launches/calendar.context';
import {
  NO_PROJECT,
  useProjectGroups,
} from '@gitroom/frontend/components/launches/helpers/use.projects';
import { ProjectGroupView } from '@gitroom/frontend/components/launches/project.group';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

const PlatformBadge: FC<{ integration: Integrations }> = ({ integration }) => {
  return integration.identifier === 'youtube' ? (
    <img
      src="/icons/platforms/youtube.svg"
      className="absolute z-10 bottom-0 -end-[5px] min-w-[16px]"
      width={16}
    />
  ) : (
    <SafeImage
      src={`/icons/platforms/${integration.identifier}.png`}
      className="rounded-[4px] absolute z-10 bottom-0 -end-[5px] min-w-[16px] min-h-[16px]"
      alt={integration.identifier}
      width={16}
      height={16}
    />
  );
};

// a channel row with a checkbox, for the phone sheets
export const IntegrationListRow: FC<{
  integration: Integrations;
  selected: boolean;
  onClick: () => void;
}> = ({ integration, selected, onClick }) => {
  return (
    <div
      onClick={onClick}
      className="flex items-center gap-[12px] py-[8px] cursor-pointer select-none"
    >
      <div className="relative">
        <ImageWithFallback
          fallbackSrc="/no-picture.jpg"
          src={integration.picture || '/no-picture.jpg'}
          className="rounded-[8px] min-w-[40px] min-h-[40px]"
          alt={integration.identifier}
          width={40}
          height={40}
        />
        <PlatformBadge integration={integration} />
      </div>
      <div className="flex-1 min-w-0 truncate text-[14px] font-[600]">
        {integration.name}
      </div>
      <Check onChange={() => {}} value={selected} />
    </div>
  );
};

export const PicksSocialsComponent: FC<{
  toolTip?: boolean;
  list?: boolean;
  // only this project starts open, without it all of them do
  project?: string | null;
}> = ({ toolTip, list, project }) => {
  const t = useT();
  const exising = useExistingData();
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  const {
    locked,
    addOrRemoveSelectedIntegration,
    integrations,
    selectedIntegrations,
  } = useLaunchStore(
    useShallow((state) => ({
      integrations: state.integrations,
      selectedIntegrations: state.selectedIntegrations,
      addOrRemoveSelectedIntegration: state.addOrRemoveSelectedIntegration,
      locked: state.locked,
    }))
  );

  const availableIntegrations = integrations.filter((f) => {
    if (exising.integration) {
      return (
        f.id === exising.integration ||
        !!exising.siblings?.some((sibling) => sibling.integration === f.id)
      );
    }
    return !f.inBetweenSteps && !f.disabled;
  });

  const setOpen = (id: string, isOpen: boolean) =>
    setToggled((all) => ({ ...all, [id]: isOpen }));

  const toggleIntegration = (integration: Integrations) => () => {
    if (exising.integration) {
      return;
    }
    // stays open after its last channel is unselected
    setOpen(integration.customer?.id || NO_PROJECT, true);
    addOrRemoveSelectedIntegration(integration, {});
  };

  const isSelected = (integration: Integrations) =>
    selectedIntegrations.some((p) => p.integration.id === integration.id);

  const groups = useProjectGroups(availableIntegrations);
  const titled = groups.some((p) => p.id !== NO_PROJECT);
  // an existing post shows all of its channels
  const onlyProject =
    !exising.integration && groups.some((p) => p.id === project);

  const renderGroups = (
    className: string,
    renderIntegration: (integration: Integrations) => ReactNode
  ) =>
    groups.map((group) => {
      const selected = group.values.filter(isSelected);
      const allSelected = selected.length === group.values.length;
      // a selected channel is never hidden, unless the user folds its project
      const isOpen =
        toggled[group.id] ??
        (!onlyProject || group.id === project || !!selected.length);

      return (
        <ProjectGroupView
          key={group.id}
          project={group}
          count={`${selected.length} / ${group.values.length}`}
          titled={titled}
          isOpen={isOpen}
          toggle={() => setOpen(group.id, !isOpen)}
          className={className}
          actions={
            !exising.integration && (
              <button
                type="button"
                className="shrink-0 text-[12px] font-[600] hover:underline"
                onClick={() => {
                  setOpen(group.id, true);
                  // the channels that are already picked keep their settings
                  group.values
                    .filter((p) => allSelected || !isSelected(p))
                    .forEach((p) => addOrRemoveSelectedIntegration(p, {}));
                }}
              >
                {allSelected
                  ? t('project_unselect_all', 'Unselect all')
                  : t('project_select_all', 'Select all')}
              </button>
            )
          }
        >
          {group.values.map(renderIntegration)}
        </ProjectGroupView>
      );
    });

  if (list) {
    return (
      <div
        className={clsx(
          'flex flex-col gap-[12px]',
          locked && 'opacity-50 pointer-events-none'
        )}
      >
        {renderGroups('flex flex-col gap-[4px]', (integration) => (
          <IntegrationListRow
            key={integration.id}
            integration={integration}
            selected={isSelected(integration)}
            onClick={toggleIntegration(integration)}
          />
        ))}
      </div>
    );
  }

  return (
    <div className={clsx('flex', locked && 'opacity-50 pointer-events-none')}>
      <div className="flex flex-1">
        <div className="innerComponent flex-1 flex">
          <div className="flex flex-col gap-[12px] flex-1 min-w-0">
            {renderGroups('flex flex-wrap gap-[12px]', (integration) => (
              <div
                key={integration.id}
                className="flex gap-[8px] items-center"
                {...(toolTip && {
                  'data-tooltip-id': 'tooltip',
                  'data-tooltip-content': integration.customer?.name
                    ? `${integration.name} · ${integration.customer.name}`
                    : integration.name,
                })}
              >
                <div
                  onClick={toggleIntegration(integration)}
                  className={clsx(
                    'cursor-pointer border-[2px] relative rounded-full flex justify-center items-center bg-fifth filter transition-all duration-500',
                    !isSelected(integration)
                      ? 'grayscale border-transparent'
                      : 'border-[#622FF6]'
                  )}
                >
                  <ImageWithFallback
                    fallbackSrc="/no-picture.jpg"
                    src={integration.picture || '/no-picture.jpg'}
                    className={clsx(
                      'rounded-full transition-all min-w-[42px] border-[1.5px] min-h-[42px]',
                      !isSelected(integration)
                        ? 'border-transparent'
                        : 'border-[#000]'
                    )}
                    alt={integration.identifier}
                    width={42}
                    height={42}
                  />
                  <PlatformBadge integration={integration} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
