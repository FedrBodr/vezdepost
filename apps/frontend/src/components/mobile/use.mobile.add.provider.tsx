'use client';

import React, { useCallback } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { AddProviderComponent } from '@gitroom/frontend/components/launches/add.provider.component';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

/**
 * Phone variant of useAddProvider: the picker opens full screen in its
 * compact list layout. `isMobile` is deliberately NOT set, since in this
 * codebase it means the React Native WebView (postiz:// deep links).
 * The full-screen layout renders no close button and a phone has no Esc,
 * so the picker carries its own header with one.
 */
export const useMobileAddProvider = (update?: () => void) => {
  const modal = useModals();
  const fetch = useFetch();
  const t = useT();
  return useCallback(async () => {
    const data = await (await fetch('/integrations')).json();
    modal.openModal({
      title: '',
      withCloseButton: true,
      removeLayout: true,
      fullScreen: true,
      children: (close: () => void) => (
        <div className="min-h-full bg-newBgColor px-[16px] pb-[16px]">
          {/* The modal's own wrapper scrolls; an overflow here would trap the
              sticky header in a box that never scrolls. The inset is on the
              header itself: once stuck it sits at the screen's top edge. */}
          <div className="sticky top-0 z-[1] -mx-[16px] mb-[8px] bg-newBgColor px-[16px] pt-[env(safe-area-inset-top)]">
            <div className="flex items-center justify-between gap-[12px] h-[56px]">
              <h2 className="text-[18px] font-[600]">
                {t('mobile_add_channel', 'Добавить канал')}
              </h2>
              <button
                type="button"
                onClick={close}
                className="h-[40px] px-[12px] rounded-[10px] bg-btnSimple text-btnText text-[14px] font-[600]"
              >
                {t('mobile_close', 'Закрыть')}
              </button>
            </div>
          </div>
          <AddProviderComponent
            invite={false}
            update={update}
            compact
            {...data}
          />
        </div>
      ),
    });
  }, [fetch, modal, update, t]);
};
