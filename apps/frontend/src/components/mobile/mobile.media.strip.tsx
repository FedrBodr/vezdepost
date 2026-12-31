'use client';

import React, { ChangeEvent, FC, ReactNode, useState } from 'react';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import type { QuickPostMedia } from '@gitroom/frontend/components/mobile/quick.post.request';
import type { PendingFile } from '@gitroom/frontend/components/mobile/use.mobile.attachments';

const isVideo = (path: string) => /\.(mp4|mov|webm|m4v)(\?|$)/i.test(path);

/** 11.9 → "0:11", 3671 → "1:01:11" */
export const formatDuration = (seconds: number) => {
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, '0');
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}`
    : `${minutes}:${rest}`;
};

const Tile: FC<{
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
}> = ({ closeLabel, onClose, children }) => (
  <div className="relative w-[72px] h-[72px] shrink-0">
    <div className="relative w-full h-full rounded-[10px] overflow-hidden bg-newBgLineColor">
      {children}
    </div>
    <button
      type="button"
      aria-label={closeLabel}
      onClick={onClose}
      className="absolute -top-[16px] -end-[16px] w-[44px] h-[44px] flex items-center justify-center"
    >
      <span
        aria-hidden="true"
        className="w-[26px] h-[26px] rounded-full bg-newBgColor text-newTextColor text-[18px] leading-[26px] text-center"
      >
        ×
      </span>
    </button>
  </div>
);

const VideoTile: FC<{ path: string }> = ({ path }) => {
  const [duration, setDuration] = useState<number | null>(null);
  const [broken, setBroken] = useState(false);
  return (
    <>
      {/* Lies beneath the video: Safari on iPhone may never say that the
          frame has loaded, and an icon on top would then hide it for good. */}
      <div
        aria-hidden="true"
        className="absolute inset-0 flex items-center justify-center text-[24px]"
      >
        🎬
      </div>
      {!broken && (
        <video
          src={`${path}#t=0.1`}
          preload="metadata"
          muted
          playsInline
          onLoadedMetadata={(event) =>
            setDuration(event.currentTarget.duration)
          }
          onError={() => setBroken(true)}
          className="absolute inset-0 w-full h-full object-cover"
        />
      )}
      {!broken && duration !== null && Number.isFinite(duration) && (
        <div className="absolute bottom-[4px] end-[4px] px-[4px] rounded-[4px] bg-black/60 text-white text-[11px] leading-[16px]">
          {formatDuration(duration)}
        </div>
      )}
    </>
  );
};

/** Files of the post: ready ones, those on their way, and the "+" tile. */
export const MobileMediaStrip: FC<{
  media: QuickPostMedia[];
  pending: PendingFile[];
  onAdd: (files: File[]) => void;
  onRemove: (id: string) => void;
  onCancel: (key: string) => void;
}> = ({ media, pending, onAdd, onRemove, onCancel }) => {
  const t = useT();
  const stage = ({ phase, percent }: PendingFile) => {
    switch (phase) {
      case 'waiting':
        return t('mobile_file_waiting', 'Ждёт');
      case 'sending':
        return `${percent} %`;
      case 'saving':
        return t('mobile_file_saving', 'Сохраняем…');
      case 'processing':
        return t('mobile_file_processing', 'Обработка');
    }
  };
  const onFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    onAdd(files);
  };
  return (
    <div className="flex flex-wrap gap-[12px]">
      {media.map((item) => (
        <Tile
          key={item.id}
          closeLabel={t('mobile_remove_media', 'Убрать')}
          onClose={() => onRemove(item.id)}
        >
          {isVideo(item.path) ? (
            <VideoTile path={item.path} />
          ) : (
            <img
              src={item.path}
              alt=""
              className="w-full h-full object-cover"
            />
          )}
        </Tile>
      ))}
      {pending.map((file) => (
        <Tile
          key={file.key}
          closeLabel={t('mobile_cancel_file', 'Отменить загрузку')}
          onClose={() => onCancel(file.key)}
        >
          <div className="w-full h-full flex items-center justify-center text-[12px] text-newTextColor">
            {stage(file)}
          </div>
          <div
            aria-hidden="true"
            className="absolute bottom-0 start-0 h-[4px] bg-btnPrimary"
            style={{ width: `${file.percent}%` }}
          />
        </Tile>
      ))}
      <label className="w-[72px] h-[72px] shrink-0 rounded-[10px] border border-dashed border-newBorder flex items-center justify-center text-[28px] text-textItemBlur cursor-pointer">
        <span aria-hidden="true">+</span>
        <input
          type="file"
          accept="image/*,video/*"
          multiple
          onChange={onFiles}
          className="sr-only"
          aria-label={t('mobile_add_media', 'Добавить фото или видео')}
        />
      </label>
    </div>
  );
};
