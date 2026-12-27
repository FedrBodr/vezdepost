'use client';

import React, {
  ChangeEvent,
  FC,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { useSearchParams } from 'next/navigation';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useIntegrationList } from '@gitroom/frontend/components/launches/helpers/use.integration.list';
import { useMobileUpload } from '@gitroom/frontend/components/mobile/use.mobile.upload';
import { useMobileGoal } from '@gitroom/frontend/components/mobile/use.mobile.goal';
import { decodeSharePayload } from '@gitroom/frontend/components/mobile/share.payload';
import {
  draftProblem,
  emptyDraft,
  localDateTimeToIso,
  QuickPostDraft,
  QuickPostMedia,
  toQuickPostBody,
} from '@gitroom/frontend/components/mobile/quick.post.request';
import {
  MobileEditor,
  textToEditorHtml,
} from '@gitroom/frontend/components/mobile/mobile.editor';
import { MobilePreview } from '@gitroom/frontend/components/mobile/mobile.preview';
import type { PreviewChannel } from '@gitroom/frontend/components/mobile/quick.post.preview';

const CHANNELS_KEY = 'vz-mobile-channels';

type Channel = PreviewChannel & {
  picture: string;
  disabled: boolean;
  refreshNeeded: boolean;
  inBetweenSteps: boolean;
};

type Result = {
  published: { id: string; name: string }[];
  failed: { id: string; name: string; error: string }[];
};

const isActive = (channel: Channel) =>
  !channel.disabled && !channel.refreshNeeded && !channel.inBetweenSteps;

const readStoredChannels = (): string[] => {
  try {
    const raw = localStorage.getItem(CHANNELS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id) => typeof id === 'string')
      : [];
  } catch {
    return [];
  }
};

const storeChannels = (ids: string[]) => {
  try {
    localStorage.setItem(CHANNELS_KEY, JSON.stringify(ids));
  } catch {
    // Private mode may block storage; the selection just will not persist.
  }
};

const isVideo = (path: string) => /\.(mp4|mov|webm|m4v)(\?|$)/i.test(path);

export const MobilePostScreen: FC = () => {
  const t = useT();
  const fetch = useFetch();
  const upload = useMobileUpload();
  const goal = useMobileGoal();
  const searchParams = useSearchParams();
  const { data, isLoading } = useIntegrationList();
  const channels: Channel[] = data || [];

  const [draft, setDraft] = useState<QuickPostDraft>(() => emptyDraft());
  const [preview, setPreview] = useState(false);
  const [dateValue, setDateValue] = useState('');
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [converting, setConverting] = useState(0);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const initialised = useRef(false);
  const conversions = useRef(new Set<AbortController>());

  // One-time init: shared payload, share errors and remembered channels.
  useEffect(() => {
    if (initialised.current) {
      return;
    }
    initialised.current = true;
    const shared = decodeSharePayload(searchParams.get('shared'));
    const shareError = searchParams.get('share_error');
    const stored = readStoredChannels();
    setDraft((current) => ({
      ...current,
      text: shared?.text || current.text,
      html: shared?.text ? textToEditorHtml(shared.text) : current.html,
      media: shared?.media || current.media,
      selected: stored,
    }));
    if (shareError) {
      setShareNotice(
        t(
          'mobile_share_error',
          'Не удалось принять файлы — попробуйте добавить их кнопкой «+»'
        )
      );
    } else if (shared?.failed) {
      setShareNotice(
        `${t('mobile_share_failed_files', 'Не загрузились файлы: ')}${
          shared.failed
        }`
      );
    }
    if ((shared || shareError) && typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('shared');
      url.searchParams.delete('share_error');
      window.history.replaceState(null, '', url.toString());
    }
  }, [searchParams, t]);

  // Drop remembered ids that no longer exist or are inactive once channels load.
  // With exactly one active channel and nothing selected, select it: there is
  // nothing to choose, so "pick at least one channel" would only be noise.
  const activeIds = useMemo(
    () => new Set(channels.filter(isActive).map((c) => c.id)),
    [channels]
  );
  useEffect(() => {
    if (!channels.length) {
      return;
    }
    setDraft((current) => {
      const selected = current.selected.filter((id) => activeIds.has(id));
      if (!selected.length && activeIds.size === 1) {
        return { ...current, selected: [...activeIds] };
      }
      return selected.length === current.selected.length
        ? current
        : { ...current, selected };
    });
  }, [channels.length, activeIds]);

  const toggleChannel = useCallback((id: string) => {
    setDraft((current) => {
      const selected = current.selected.includes(id)
        ? current.selected.filter((x) => x !== id)
        : [...current.selected, id];
      storeChannels(selected);
      return { ...current, selected };
    });
  }, []);

  const setSchedule = useCallback(
    (type: 'now' | 'queue' | 'date') => {
      setDraft((current) => ({
        ...current,
        schedule:
          type === 'date'
            ? {
                type: 'date',
                date: dateValue ? localDateTimeToIso(dateValue) : '',
              }
            : { type },
      }));
    },
    [dateValue]
  );

  const onDateChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setDateValue(value);
    setDraft((current) => ({
      ...current,
      schedule: { type: 'date', date: value ? localDateTimeToIso(value) : '' },
    }));
  }, []);

  const onFiles = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files || []);
      event.target.value = '';
      for (const file of files) {
        setUploading((n) => n + 1);
        const conversion = new AbortController();
        try {
          const media = await upload(
            file,
            () => {
              conversions.current.add(conversion);
              setConverting(conversions.current.size);
            },
            conversion.signal
          );
          if (media) {
            setDraft((current) => ({
              ...current,
              media: [...current.media, media],
            }));
          }
        } catch (error) {
          setUploadErrors((list) => [
            ...list,
            `${file.name}: ${(error as Error).message}`,
          ]);
        } finally {
          conversions.current.delete(conversion);
          setConverting(conversions.current.size);
          setUploading((n) => n - 1);
        }
      }
    },
    [upload]
  );

  const cancelConversions = useCallback(() => {
    conversions.current.forEach((conversion) => conversion.abort());
    setConverting(0);
  }, []);

  const removeMedia = useCallback((id: string) => {
    setDraft((current) => ({
      ...current,
      media: current.media.filter((m) => m.id !== id),
    }));
  }, []);

  const problem = draftProblem(draft);
  const canSend = !problem && !sending && uploading === 0;

  const send = useCallback(async () => {
    if (!canSend) {
      return;
    }
    setSending(true);
    setServerError(null);
    setResult(null);
    try {
      const response = await fetch('/posts/quick', {
        method: 'POST',
        body: JSON.stringify(toQuickPostBody(draft)),
      });
      if (response.status === 400) {
        const body = await response.json().catch(() => ({}));
        setServerError(
          typeof body?.message === 'string'
            ? body.message
            : t('mobile_send_failed', 'Не удалось отправить, попробуйте ещё раз')
        );
        return;
      }
      if (!response.ok) {
        setServerError(
          t('mobile_send_failed', 'Не удалось отправить, попробуйте ещё раз')
        );
        return;
      }
      const outcome = (await response.json()) as Result;
      setResult(outcome);
      goal('mobile_quick_post_sent');
      if (outcome.failed.length === 0) {
        setDraft((current) => ({ ...emptyDraft(), selected: current.selected }));
        setPreview(false);
        setDateValue('');
        setUploadErrors([]);
      } else {
        // A retry must only go to the channels that did not get the post.
        const failedIds = new Set(outcome.failed.map((f) => f.id));
        setDraft((current) => {
          const selected = current.selected.filter((id) => failedIds.has(id));
          storeChannels(selected);
          return { ...current, selected };
        });
      }
    } catch {
      setServerError(
        t('mobile_send_failed', 'Не удалось отправить, попробуйте ещё раз')
      );
    } finally {
      setSending(false);
    }
  }, [canSend, draft, fetch, goal, t]);

  if (isLoading) {
    return null;
  }

  if (channels.length === 0) {
    return (
      <div className="flex flex-col gap-[16px] pt-[32px] items-start">
        <h1 className="text-[22px] font-[600]">
          {t('mobile_first_run_title', 'Начнём с первого канала')}
        </h1>
        <p className="text-[15px] text-textItemBlur">
          {t(
            'mobile_first_run_hint',
            'Подключите Telegram, VK или другой канал — после этого можно будет постить с телефона.'
          )}
        </p>
        <Link
          href="/m/channels"
          className="h-[48px] px-[20px] inline-flex items-center rounded-[12px] bg-btnPrimary text-btnText text-[15px] font-[600]"
        >
          {t('mobile_first_run_cta', 'Подключить первый канал')}
        </Link>
      </div>
    );
  }

  const scheduleButton = (type: 'now' | 'queue' | 'date', label: string) => (
    <button
      type="button"
      onClick={() => setSchedule(type)}
      aria-pressed={draft.schedule.type === type}
      className={clsx(
        'flex-1 h-[44px] rounded-[10px] text-[14px] font-[600]',
        draft.schedule.type === type
          ? 'bg-boxFocused text-textItemFocused'
          : 'bg-newBgColorInner text-textItemBlur'
      )}
    >
      {label}
    </button>
  );

  const viewButton = (value: boolean, label: string) => (
    <button
      type="button"
      onClick={() => setPreview(value)}
      aria-pressed={preview === value}
      className={clsx(
        'flex-1 h-[44px] rounded-[10px] text-[14px] font-[600]',
        preview === value
          ? 'bg-boxFocused text-textItemFocused'
          : 'bg-newBgColorInner text-textItemBlur'
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col gap-[16px] pt-[16px]">
      {shareNotice && (
        <div className="text-[13px] text-amber-400">{shareNotice}</div>
      )}
      <div className="flex gap-[8px]">
        {viewButton(false, t('mobile_view_text', 'Текст'))}
        {viewButton(true, t('mobile_view_preview', 'Как будет'))}
      </div>
      {/* Hidden, not unmounted: the undo history survives a look at the preview. */}
      <div className={clsx(preview && 'hidden')}>
        <MobileEditor
          html={draft.html || ''}
          onChange={({ html, text }) =>
            setDraft((current) => ({ ...current, html, text }))
          }
        />
      </div>
      {preview && (
        <MobilePreview
          html={draft.html}
          media={draft.media}
          channels={channels.filter(({ id }) => draft.selected.includes(id))}
        />
      )}

      <div className="flex gap-[8px] overflow-x-auto">
        {draft.media.map((item: QuickPostMedia) => (
          <div key={item.id} className="relative w-[72px] h-[72px] shrink-0">
            {isVideo(item.path) ? (
              <div className="w-full h-full rounded-[10px] bg-newBgLineColor flex items-center justify-center text-[24px]">
                🎬
              </div>
            ) : (
              <img
                src={item.path}
                alt=""
                className="w-full h-full rounded-[10px] object-cover"
              />
            )}
            <button
              type="button"
              aria-label={t('mobile_remove_media', 'Убрать')}
              onClick={() => removeMedia(item.id)}
              className="absolute -top-[8px] -end-[8px] w-[32px] h-[32px] rounded-full bg-newBgColor text-newTextColor text-[18px] leading-[32px] text-center"
            >
              ×
            </button>
          </div>
        ))}
        <label className="w-[72px] h-[72px] shrink-0 rounded-[10px] border border-dashed border-newBorder flex items-center justify-center text-[28px] text-textItemBlur cursor-pointer">
          <span aria-hidden="true">{uploading ? '…' : '+'}</span>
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
      {converting > 0 && (
        <div className="flex items-center gap-[12px] text-[13px] text-textItemBlur">
          <div role="status" className="flex-1">
            {t(
              'mobile_video_processing',
              'Видео обрабатывается, это может занять несколько минут. Не закрывайте страницу.'
            )}
          </div>
          <button
            type="button"
            onClick={cancelConversions}
            className="shrink-0 min-h-[44px] px-[12px] rounded-[8px] border border-newBorder text-newTextColor"
          >
            {t('mobile_cancel_upload', 'Отменить')}
          </button>
        </div>
      )}
      {uploadErrors.map((message) => (
        <div key={message} className="text-[13px] text-amber-400">
          {message}
        </div>
      ))}

      <div
        data-testid="channel-strip"
        className="flex gap-[8px] overflow-x-auto -mx-[16px] px-[16px]"
      >
        {channels.map((channel) => {
          const active = isActive(channel);
          const selected = draft.selected.includes(channel.id);
          return (
            <button
              key={channel.id}
              type="button"
              disabled={!active}
              aria-pressed={selected}
              onClick={() => toggleChannel(channel.id)}
              title={
                active
                  ? undefined
                  : t('mobile_channel_reconnect', 'Нужно переподключить')
              }
              className={clsx(
                // Capped so a long channel name leaves the next chips in view.
                'flex items-center gap-[6px] shrink-0 max-w-[220px] h-[40px] ps-[6px] pe-[12px] rounded-full text-[14px] font-[600]',
                selected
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
      </div>

      <div className="flex gap-[8px]">
        {scheduleButton('now', t('mobile_schedule_now', 'Сейчас'))}
        {scheduleButton('queue', t('mobile_schedule_queue', 'В очередь'))}
        {scheduleButton('date', t('mobile_schedule_date', 'Дата'))}
      </div>
      {draft.schedule.type === 'date' && (
        <input
          type="datetime-local"
          value={dateValue}
          onChange={onDateChange}
          aria-label={t('mobile_schedule_date', 'Дата')}
          className="h-[44px] rounded-[10px] bg-newBgColorInner px-[12px] text-newTextColor"
        />
      )}

      <button
        type="button"
        onClick={() => void send()}
        disabled={!canSend}
        className="h-[52px] rounded-[12px] bg-btnPrimary text-btnText text-[16px] font-[600] disabled:opacity-50"
      >
        {sending
          ? t('mobile_sending', 'Отправляем…')
          : t('mobile_publish', 'Опубликовать')}
      </button>
      {problem && !result && (
        <div className="text-[13px] text-textItemBlur">{problem}</div>
      )}
      {serverError && (
        <div className="text-[14px] text-amber-400">{serverError}</div>
      )}
      {result && (
        <div className="flex flex-col gap-[4px] text-[14px]">
          {result.published.length > 0 && (
            <div>
              {`${t('mobile_result_published', '✅ Ушло: ')}${result.published
                .map((p) => p.name)
                .join(', ')}`}
            </div>
          )}
          {result.failed.map((f) => (
            <div key={f.id} className="text-amber-400">
              {`⚠️ ${f.name}: ${f.error}`}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
