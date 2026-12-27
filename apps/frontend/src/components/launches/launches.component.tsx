'use client';

import {
  AddProviderButton,
  CustomVariables,
} from '@gitroom/frontend/components/launches/add.provider.component';
import { NoChannelsGuides } from '@gitroom/frontend/components/onboarding/onboarding.guides';
import React, { FC, useCallback, useEffect, useMemo, useState } from 'react';
import SafeImage from '@gitroom/react/helpers/safe.image';
import { capitalize, orderBy } from 'lodash';
import { CalendarWeekProvider } from '@gitroom/frontend/components/launches/calendar.context';
import { Filters } from '@gitroom/frontend/components/launches/filters';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import clsx from 'clsx';
import { useUser } from '../layout/user.context';
import { Menu } from '@gitroom/frontend/components/launches/menu/menu';
import { useRouter, useSearchParams } from 'next/navigation';
import { Integration } from '@prisma/client';
import ImageWithFallback from '@gitroom/react/helpers/image.with.fallback';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useFireEvents } from '@gitroom/helpers/utils/use.fire.events';
import { Calendar } from './calendar';
import { useDrag, useDrop } from 'react-dnd';
import { DNDProvider } from '@gitroom/frontend/components/launches/helpers/dnd.provider';
import { GeneratorComponent } from './generator/generator';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { NewPost } from '@gitroom/frontend/components/launches/new.post';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useIntegrationList } from '@gitroom/frontend/components/launches/helpers/use.integration.list';
import useCookie from 'react-use-cookie';
import { Onboarding } from '@gitroom/frontend/components/onboarding/onboarding';
import { ChannelsAfterPayment } from '@gitroom/frontend/components/layout/check.payment';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { PlusIcon, TrashIcon } from '@gitroom/frontend/components/ui/icons';
import { ProjectNameForm } from '@gitroom/frontend/components/launches/customer.modal';
import { ProjectGroup } from '@gitroom/frontend/components/launches/project.group';
import {
  NO_PROJECT,
  ProjectGroup as ProjectGroupInterface,
  useProjectGroups,
  useProjects,
} from '@gitroom/frontend/components/launches/helpers/use.projects';

export const SVGLine = () => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="5"
      height="52"
      viewBox="0 0 5 52"
      fill="none"
      className="rtl:rotate-180"
    >
      <path
        d="M0.5 4C0.5 1.79086 2.29086 0 4.5 0V52C2.29086 52 0.5 50.2091 0.5 48V4Z"
        fill="url(#paint0_linear_1930_1119)"
      />
      <path
        d="M0.5 4C0.5 1.79086 2.29086 0 4.5 0V52C2.29086 52 0.5 50.2091 0.5 48V4Z"
        fill="url(#paint1_radial_1930_1119)"
      />
      <defs>
        <linearGradient
          id="paint0_linear_1930_1119"
          x1="-7"
          y1="-27.7727"
          x2="-2.58929"
          y2="-28.6843"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#662FDA" />
          <stop offset="1" stopColor="#5720CB" />
        </linearGradient>
        <radialGradient
          id="paint1_radial_1930_1119"
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(1.19333 7.45342) rotate(21.2064) scale(16.1503 188.627)"
        >
          <stop stopColor="#8C66FF" />
          <stop offset="1" stopColor="#8C66FF" stopOpacity="0" />
        </radialGradient>
      </defs>
    </svg>
  );
};
interface MenuComponentInterface {
  refreshChannel: (
    integration: Integration & {
      identifier: string;
    }
  ) => () => void;
  collapsed: boolean;
  continueIntegration: (integration: Integration) => () => void;
  totalNonDisabledChannels: number;
  mutate: (shouldReload?: boolean) => void;
  update: (shouldReload: boolean) => void;
}
const EditPencil = () => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
    >
      <path
        d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};

export const MenuGroupComponent: FC<
  MenuComponentInterface & {
    changeItemGroup: (id: string, group: string) => void;
    updateProjects: () => Promise<any>;
    titled: boolean;
    group: ProjectGroupInterface<
      Integration & {
        identifier: string;
        changeProfilePicture: boolean;
        changeNickName: boolean;
      }
    >;
  }
> = (props) => {
  const {
    group,
    titled,
    mutate,
    update,
    updateProjects,
    continueIntegration,
    totalNonDisabledChannels,
    refreshChannel,
    changeItemGroup,
    collapsed,
  } = props;
  const t = useT();
  const fetch = useFetch();
  const modals = useModals();
  const toaster = useToaster();
  const renameProject = useCallback(() => {
    modals.openModal({
      title: t('project_rename', 'Rename project'),
      children: (close) => (
        <ProjectNameForm
          project={group}
          onSave={async () => {
            await updateProjects();
            toaster.show(t('project_saved', 'Project saved'), 'success');
            close();
          }}
        />
      ),
    });
  }, [group, updateProjects, t]);
  const deleteProject = useCallback(async () => {
    if (
      !(await deleteDialog(
        t(
          'project_delete_confirm',
          'Delete the project? Its channels and posts stay, the channels move to "No project".'
        ),
        t('project_delete_yes', 'Yes, delete it')
      ))
    ) {
      return;
    }
    const response = await fetch(`/integrations/customers/${group.id}`, {
      method: 'DELETE',
    }).catch(() => undefined);
    await updateProjects();
    if (!response?.ok) {
      toaster.show(
        t('project_save_error', 'Could not save the project'),
        'warning'
      );
      return;
    }
    toaster.show(t('project_deleted', 'Project deleted'), 'success');
  }, [group.id, updateProjects, t]);
  const [collectedProps, drop] = useDrop(
    () => ({
      accept: 'menu',
      drop: (item: { id: string }) => {
        changeItemGroup(item.id, group.id);
      },
      collect: (monitor) => ({
        isOver: !!monitor.isOver(),
      }),
    }),
    [changeItemGroup, group.id]
  );
  return (
    <div
      className="relative"
      // @ts-ignore
      ref={drop}
    >
      {collectedProps.isOver && (
        <div className="absolute start-0 top-0 w-full h-full pointer-events-none">
          <div className="w-full h-full start-0 top-0 relative">
            <div className="bg-white/30 w-full h-full p-[8px] box-content rounded-md" />
          </div>
        </div>
      )}
      <ProjectGroup
        project={group}
        count={group.values.length}
        titled={titled}
        collapsed={collapsed}
        className="gap-[12px] flex flex-col relative"
        actions={
          group.id !== NO_PROJECT && (
            <div className="hidden group-hover/project:flex group-focus-within/project:flex mobile:flex gap-[8px] mobile:gap-[16px] shrink-0">
              <button
                type="button"
                aria-label={t('project_rename', 'Rename project')}
                data-tooltip-id="tooltip"
                data-tooltip-content={t('project_rename', 'Rename project')}
                className="hover:opacity-70"
                onClick={renameProject}
              >
                <EditPencil />
              </button>
              <button
                type="button"
                aria-label={t('project_delete', 'Delete project')}
                data-tooltip-id="tooltip"
                data-tooltip-content={t('project_delete', 'Delete project')}
                className="hover:opacity-70"
                onClick={deleteProject}
              >
                <TrashIcon size={14} />
              </button>
            </div>
          )
        }
      >
        {!group.values.length && !collapsed && (
          <div className="mobile:hidden text-[12px] text-textItemBlur">
            {t('project_empty', 'Drag a channel here')}
          </div>
        )}
        {group.values.map((integration) => (
          <MenuComponent
            collapsed={collapsed}
            key={integration.id}
            integration={integration}
            mutate={mutate}
            continueIntegration={continueIntegration}
            update={update}
            refreshChannel={refreshChannel}
            totalNonDisabledChannels={totalNonDisabledChannels}
          />
        ))}
      </ProjectGroup>
    </div>
  );
};
export const MenuComponent: FC<
  MenuComponentInterface & {
    integration: Integration & {
      identifier: string;
      changeProfilePicture: boolean;
      changeNickName: boolean;
      refreshNeeded?: boolean;
    };
  }
> = (props) => {
  const {
    totalNonDisabledChannels,
    continueIntegration,
    refreshChannel,
    mutate,
    update,
    integration,
    collapsed,
  } = props;
  const user = useUser();
  const t = useT();
  const [collected, drag, dragPreview] = useDrag(
    () => ({
      type: 'menu',
      item: {
        id: integration.id,
      },
    }),
    [integration.id]
  );
  return (
    <div
      // @ts-ignore
      ref={dragPreview}
      {...(integration.refreshNeeded && {
        onClick: refreshChannel(integration),
        'data-tooltip-id': 'tooltip',
        'data-tooltip-content': t(
          'channel_disconnected_click_to_reconnect',
          'Channel disconnected, click to reconnect.'
        ),
      })}
      {...(collapsed
        ? {
            'data-tooltip-id': 'tooltip',
            'data-tooltip-content': integration.name,
          }
        : {})}
      className={clsx(
        'flex gap-[12px] items-center bg-newBgColorInner hover:bg-boxHover group/profile transition-all rounded-e-[8px]',
        integration.refreshNeeded && 'cursor-pointer'
      )}
    >
      <div
        className={clsx(
          'relative gap-[6px] flex justify-center items-center',
          integration.disabled && 'opacity-50'
        )}
      >
        <div className="h-full w-[4px] -ms-[12px] rounded-s-[3px] opacity-0 group-hover/profile:opacity-100 transition-opacity">
          <SVGLine />
        </div>
        {(integration.inBetweenSteps || integration.refreshNeeded) && (
          <div
            className="absolute start-0 top-0 w-[39px] h-[46px] cursor-pointer"
            onClick={
              integration.refreshNeeded
                ? refreshChannel(integration)
                : continueIntegration(integration)
            }
          >
            <div className="bg-red-500 w-[15px] h-[15px] rounded-full start-[5px] top-[5px] absolute z-[200] text-[10px] flex justify-center items-center">
              !
            </div>
            <div className="bg-primary/60 w-[39px] h-[46px] start-0 top-0 absolute rounded-full z-[199]" />
          </div>
        )}
        <ImageWithFallback
          fallbackSrc={'/no-picture.jpg'}
          src={integration.picture || '/no-picture.jpg'}
          className="rounded-[8px] min-w-[36px] min-h-[36px]"
          alt={integration.identifier}
          width={36}
          height={36}
        />
        {integration.identifier === 'youtube' ? (
          <img
            src="/icons/platforms/youtube.svg"
            className="absolute z-10 bottom-[5px] -end-[5px]"
            width={20}
          />
        ) : (
          <SafeImage
            src={`/icons/platforms/${integration.identifier}.png`}
            className="rounded-[8px] absolute z-10 bottom-[5px] -end-[5px] border border-fifth"
            alt={integration.identifier}
            width={18.41}
            height={18.41}
          />
        )}
      </div>
      <div
        // @ts-ignore
        ref={drag}
        {...(integration.disabled &&
        totalNonDisabledChannels === user?.totalChannels
          ? {
              'data-tooltip-id': 'tooltip',
              'data-tooltip-content': t(
                'channel_disabled_upgrade_plan',
                'This channel is disabled, please upgrade your plan to enable it.'
              ),
            }
          : {})}
        role="Handle"
        className={clsx(
          'group-[.sidebar]:hidden flex-1 whitespace-nowrap text-ellipsis overflow-hidden cursor-move',
          integration.disabled && 'opacity-50'
        )}
      >
        {integration.name}
      </div>
      <Menu
        canChangeProfilePicture={integration.changeProfilePicture}
        canChangeNickName={integration.changeNickName}
        refreshChannel={refreshChannel}
        mutate={mutate}
        onChange={update}
        id={integration.id}
        canEnable={
          user?.totalChannels! > totalNonDisabledChannels &&
          integration.disabled
        }
        canDisable={!integration.disabled}
      />
    </div>
  );
};
export const LaunchesComponent = () => {
  const fetch = useFetch();
  const user = useUser();
  const { billingEnabled } = useVariables();
  const router = useRouter();
  const search = useSearchParams();
  const toast = useToaster();
  const fireEvents = useFireEvents();
  const t = useT();
  const modal = useModals();
  const [reload, setReload] = useState(false);
  const [collapseMenu, setCollapseMenu] = useCookie('collapseMenu', '0');
  const [channelsOpen, setChannelsOpen] = useState(false);
  const [mode] = useCookie('mode', 'dark');
  const { isLoading, data: integrations, mutate } = useIntegrationList();
  const { data: projects, mutate: mutateProjects } = useProjects();

  const totalNonDisabledChannels = useMemo(() => {
    return (
      integrations?.filter((integration: any) => !integration.disabled)
        ?.length || 0
    );
  }, [integrations]);
  const updateProjects = useCallback(
    () => Promise.all([mutate(), mutateProjects()]),
    [mutate, mutateProjects]
  );
  const createProject = useCallback(() => {
    modal.openModal({
      title: t('project_create', 'Create project'),
      children: (close) => (
        <ProjectNameForm
          onSave={async () => {
            await updateProjects();
            toast.show(t('project_saved', 'Project saved'), 'success');
            close();
          }}
        />
      ),
    });
  }, [updateProjects, t]);
  const sortedIntegrations = useMemo(() => {
    return orderBy(
      integrations,
      ['type', 'disabled', 'identifier'],
      ['desc', 'asc', 'asc']
    );
  }, [integrations]);
  const projectGroups = useProjectGroups(sortedIntegrations, projects);
  const hasProjects = projectGroups.some((p) => p.id !== NO_PROJECT);
  // "No project" takes channels also when it is empty
  const menuIntegrations = useMemo(() => {
    return hasProjects && !projectGroups.some((p) => p.id === NO_PROJECT)
      ? [...projectGroups, { id: NO_PROJECT, name: '', values: [] }]
      : projectGroups;
  }, [projectGroups, hasProjects]);
  const changeItemGroup = useCallback(
    async (id: string, group: string) => {
      const from = integrations.find((p: any) => p.id === id)?.customer?.id;
      if ((from || NO_PROJECT) === group) {
        return;
      }
      const project = projectGroups.find((p) => p.id === group);
      mutate(
        integrations.map((integration: any) => {
          if (integration.id === id) {
            return {
              ...integration,
              customer:
                project && group !== NO_PROJECT
                  ? { id: project.id, name: project.name }
                  : null,
            };
          }
          return integration;
        }),
        false
      );
      const response = await fetch(`/integrations/${id}/group`, {
        method: 'PUT',
        body: JSON.stringify({
          group: group === NO_PROJECT ? '' : group,
        }),
      }).catch(() => undefined);
      if (!response?.ok) {
        toast.show(
          t('project_save_error', 'Could not save the project'),
          'warning'
        );
        // the project could have been deleted in another tab
        mutateProjects();
      }
      mutate();
    },
    [integrations, projectGroups, mutate, mutateProjects, t]
  );
  const update = useCallback(async (shouldReload: boolean) => {
    if (shouldReload) {
      setReload(true);
    }
    await mutate();
    if (shouldReload) {
      setReload(false);
    }
  }, []);
  const continueIntegration = useCallback(
    (integration: any) => async () => {
      router.push(
        `/launches?added=${integration.identifier}&continue=${integration.id}`
      );
    },
    []
  );
  const refreshChannel = useCallback(
    (
        integration: Integration & {
          identifier: string;
          isCustomFields?: boolean;
          customFields?: any[];
        }
      ) =>
      async () => {
        // Custom-fields providers (Bluesky, etc.) have no OAuth URL to redirect
        // to: reconnect by re-entering the credentials, like the menu does.
        if (integration.isCustomFields) {
          modal.openModal({
            title: t('custom_url', 'Custom URL'),
            withCloseButton: false,
            classNames: {
              modal: 'md',
            },
            children: (
              <CustomVariables
                identifier={integration.identifier}
                gotoUrl={(url: string) => router.push(url)}
                variables={integration.customFields || []}
              />
            ),
          });
          return;
        }

        const { url } = await (
          await fetch(
            `/integrations/social/${integration.identifier}?refresh=${integration.internalId}`,
            {
              method: 'GET',
            }
          )
        ).json();
        window.location.href = url;
      },
    []
  );
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    if (search.get('msg')) {
      toast.show(search.get('msg')!, 'success');
      window?.opener?.postMessage(
        {
          msg: search.get('msg')!,
          success: false,
        },
        '*'
      );
    }
    if (search.get('added')) {
      fireEvents('channel_added');
      window?.opener?.postMessage(
        {
          msg: t('channel_added', 'Channel added'),
          success: true,
        },
        '*'
      );
    }
    if (window.opener) {
      window.close();
    }
  }, []);
  if (isLoading || reload) {
    return (
      <div className="bg-newBgColorInner p-[20px] flex flex-1 flex-col gap-[15px] transition-all items-center justify-center">
        <LoadingComponent />
      </div>
    );
  }

  // @ts-ignore
  return (
    <DNDProvider>
      <Onboarding />
      <ChannelsAfterPayment integrations={integrations} />
      <CalendarWeekProvider integrations={sortedIntegrations}>
        {channelsOpen && (
          <div
            className="hidden mobile:block fixed inset-0 bg-newBackdrop opacity-60 z-[149]"
            onClick={() => setChannelsOpen(false)}
          />
        )}
        <div
          className={clsx(
            'flex relative flex-col',
            collapseMenu === '1' && !channelsOpen
              ? 'group sidebar w-[100px]'
              : 'w-[260px]',
            channelsOpen
              ? 'mobile:fixed mobile:inset-x-0 mobile:bottom-0 mobile:z-[150] mobile:w-full mobile:max-h-[80vh] mobile:rounded-t-[16px] mobile:overflow-hidden'
              : 'mobile:hidden'
          )}
        >
          <div
            className={clsx(
              'bg-newBgColorInner p-[20px] flex flex-col gap-[15px] transition-all absolute start-0 top-0 w-full h-full mobile:static mobile:h-auto mobile:max-h-[80vh] mobile:pb-[80px] overflow-x-hidden overflow-y-auto scrollbar scrollbar-thumb-fifth scrollbar-track-newBgColor'
            )}
          >
            <div className="flex items-center">
              <h2 className="group-[.sidebar]:hidden flex-1 text-[20px] font-[500]">
                {t('channels')}
              </h2>
              <button
                type="button"
                aria-label={t('project_create', 'Create project')}
                data-tooltip-id="tooltip"
                data-tooltip-content={t('project_create', 'Create project')}
                onClick={createProject}
                className="group-[.sidebar]:hidden me-[8px] text-btnText bg-btnSimple rounded-[6px] w-[24px] h-[24px] mobile:w-[28px] mobile:h-[28px] flex items-center justify-center select-none"
              >
                <PlusIcon size={12} />
              </button>
              <div
                onClick={() => setChannelsOpen(false)}
                className="hidden mobile:flex text-btnText bg-btnSimple rounded-[6px] w-[28px] h-[28px] items-center justify-center cursor-pointer select-none"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="12"
                  height="12"
                  viewBox="0 0 12 12"
                  fill="none"
                >
                  <path
                    d="M1 1L11 11M11 1L1 11"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>
              </div>
              <div
                onClick={() =>
                  setCollapseMenu(collapseMenu === '1' ? '0' : '1')
                }
                className="group-[.sidebar]:rotate-[180deg] group-[.sidebar]:mx-auto mobile:hidden text-btnText bg-btnSimple rounded-[6px] w-[24px] h-[24px] flex items-center justify-center cursor-pointer select-none"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="7"
                  height="13"
                  viewBox="0 0 7 13"
                  fill="none"
                >
                  <path
                    d="M6 11.5L1 6.5L6 1.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
            </div>
            <div className="flex flex-col gap-[8px] group-[.sidebar]:mx-auto group-[.sidebar]:w-[44px]">
              <AddProviderButton update={() => update(true)} />
              <div className="flex gap-[8px] group-[.sidebar]:flex-col mobile:hidden">
                {sortedIntegrations?.length > 0 && <NewPost />}
                {sortedIntegrations?.length > 0 &&
                  user?.tier?.ai &&
                  billingEnabled && <GeneratorComponent />}
              </div>
            </div>
            <div className="gap-[32px] flex flex-col select-none flex-1">
              {sortedIntegrations.length === 0 &&
                (collapseMenu === '0' || channelsOpen) && (
                  <div className="flex-1 max-h-[500px] justify-center items-center flex">
                    <div className="flex flex-col gap-[12px] text-center">
                      <img
                        src={
                          mode === 'dark'
                            ? '/no-channels.svg'
                            : '/no-channels-colors.svg'
                        }
                        alt="No channels"
                        className="mx-auto min-w-[100%]"
                      />
                      <div className="font-[600] text-[20px]">
                        {t('no_channels', 'No channels yet')}
                      </div>
                      <div className="text-[14px]">
                        {t('connect_your_accounts')}
                      </div>
                      <NoChannelsGuides />
                    </div>
                  </div>
                )}
              {menuIntegrations.map((menu) => (
                <MenuGroupComponent
                  collapsed={collapseMenu === '1' && !channelsOpen}
                  changeItemGroup={changeItemGroup}
                  key={menu.id}
                  group={menu}
                  titled={hasProjects}
                  updateProjects={updateProjects}
                  mutate={mutate}
                  continueIntegration={continueIntegration}
                  update={update}
                  refreshChannel={refreshChannel}
                  totalNonDisabledChannels={totalNonDisabledChannels}
                />
              ))}
            </div>
            <div className="mt-[5px] text-center flex flex-col mobile:hidden">
              {billingEnabled && user?.isLifetime && (
                <div>{capitalize(user?.tier?.current || '')} tier</div>
              )}
              <div>
                {process.env.NEXT_PUBLIC_VERSION
                  ? process.env.NEXT_PUBLIC_VERSION
                  : ''}
              </div>
            </div>
          </div>
        </div>
        <div className="bg-newBgColorInner flex-1 min-w-0 flex-col flex p-[20px] mobile:p-[12px] gap-[12px] mobile:min-h-[600px]">
          <div className="hidden mobile:flex gap-[8px]">
            <div
              onClick={() => setChannelsOpen(true)}
              className="cursor-pointer h-[44px] px-[12px] bg-btnSimple text-btnText rounded-[8px] flex items-center gap-[8px] select-none"
            >
              <div className="flex -space-x-[10px] rtl:space-x-reverse">
                {sortedIntegrations.slice(0, 3).map((integration: any) => (
                  <ImageWithFallback
                    key={integration.id}
                    fallbackSrc={`/icons/platforms/${integration.identifier}.png`}
                    src={integration.picture}
                    className="rounded-full border-2 border-btnSimple"
                    alt={integration.identifier}
                    width={24}
                    height={24}
                  />
                ))}
              </div>
              <div className="text-[14px] font-[500]">
                {sortedIntegrations.length || t('channels')}
              </div>
            </div>
            {sortedIntegrations?.length > 0 ? (
              <>
                <NewPost />
                {user?.tier?.ai && billingEnabled && <GeneratorComponent />}
              </>
            ) : (
              <div className="flex-1">
                <AddProviderButton update={() => update(true)} />
              </div>
            )}
          </div>
          <Filters />
          <div className="flex-1 flex">
            <Calendar />
          </div>
        </div>
      </CalendarWeekProvider>
    </DNDProvider>
  );
};
