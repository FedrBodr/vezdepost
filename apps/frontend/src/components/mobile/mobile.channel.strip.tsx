'use client';

import React, { FC, useState } from 'react';
import clsx from 'clsx';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import type { PreviewChannel } from '@gitroom/frontend/components/mobile/quick.post.preview';

export type Channel = PreviewChannel & {
  picture: string;
  disabled: boolean;
  refreshNeeded: boolean;
  inBetweenSteps: boolean;
};

export const VISIBLE_CHANNELS = 6;

export const isActive = (channel: Channel) =>
  !channel.disabled && !channel.refreshNeeded && !channel.inBetweenSteps;

/** Where the post goes. Wraps, so no channel is ever off the screen edge. */
export const MobileChannelStrip: FC<{
  channels: Channel[];
  selected: string[];
  onToggle: (id: string) => void;
}> = ({ channels, selected, onToggle }) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const visible = channels.filter(
    ({ id }, index) =>
      open || index < VISIBLE_CHANNELS || selected.includes(id)
  );
  const hidden = channels.length - visible.length;
  return (
    <div data-testid="channel-strip" className="flex flex-wrap gap-[8px]">
      {visible.map((channel) => {
        const active = isActive(channel);
        const pressed = selected.includes(channel.id);
        return (
          <button
            key={channel.id}
            type="button"
            disabled={!active}
            aria-pressed={pressed}
            onClick={() => onToggle(channel.id)}
            title={
              active
                ? undefined
                : t('mobile_channel_reconnect', 'Нужно переподключить')
            }
            className={clsx(
              'flex items-center gap-[6px] max-w-full h-[44px] ps-[6px] pe-[12px] rounded-full text-[14px] font-[600]',
              pressed
                ? 'bg-boxFocused text-textItemFocused'
                : 'bg-newBgColorInner text-textItemBlur',
              !active && 'opacity-40'
            )}
          >
            <img
              src={channel.picture}
              alt=""
              className="w-[28px] h-[28px] shrink-0 rounded-full object-cover"
            />
            <span className="truncate">{channel.name}</span>
          </button>
        );
      })}
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="h-[44px] px-[12px] rounded-full border border-newBorder text-[14px] font-[600] text-newTextColor"
        >
          {`${t('mobile_channels_more', 'Ещё')} ${hidden}`}
        </button>
      )}
    </div>
  );
};
