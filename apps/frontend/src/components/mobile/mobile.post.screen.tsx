'use client';

import React, {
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
import dayjs from 'dayjs';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useIntegrationList } from '@gitroom/frontend/components/launches/helpers/use.integration.list';
import {
  Channel,
  isActive,
  MobileChannelStrip,
} from '@gitroom/frontend/components/mobile/mobile.channel.strip';
import {
  Result,
  useMobileComposer,
} from '@gitroom/frontend/components/mobile/mobile.composer';
import { useKeyboardInset } from '@gitroom/frontend/components/mobile/use.keyboard.inset';
import { decodeSharePayload } from '@gitroom/frontend/components/mobile/share.payload';
import {
  draftProblem,
  localDateTimeToIso,
} from '@gitroom/frontend/components/mobile/quick.post.request';
import { MobileEditor } from '@gitroom/frontend/components/mobile/mobile.editor';
import { MobileMediaStrip } from '@gitroom/frontend/components/mobile/mobile.media.strip';
import { MobilePreview } from '@gitroom/frontend/components/mobile/mobile.preview';

const useResultText = () => {
  const t = useT();
  return ({ published, schedule }: Result) => {
    const channels = published.map(({ name }) => name).join(', ');
    // names go to the screen as text, React escapes them
    const interpolation = { escapeValue: false };
    switch (schedule.type) {
      case 'now':
        return t(
          'mobile_result_now',
          'Sending: {{channels}}. The result is on the "Posts" tab',
          { channels, interpolation }
        );
      case 'queue':
        return t(
          'mobile_result_queue',
          'Added to the queue: {{channels}}. The time is on the "Posts" tab',
          { channels, interpolation }
        );
      case 'date':
        return t(
          'mobile_result_date',
          'Scheduled for {{date}}: {{channels}}',
          {
            date: dayjs(schedule.date).format('DD.MM HH:mm'),
            channels,
            interpolation,
          }
        );
    }
  };
};

export const MobilePostScreen: FC = () => {
  const t = useT();
  const searchParams = useSearchParams();
  const { data, isLoading } = useIntegrationList();
  const channels: Channel[] = data || [];

  const {
    draft,
    setDraft,
    dateValue,
    setDateValue,
    attachments,
    removeMedia,
    toggleChannel,
    isEmpty,
    canSend,
    sending,
    result,
    serverError,
    send,
    notices,
    appendShared,
    startOver,
    clear,
  } = useMobileComposer();
  const uploading = attachments.pending.length > 0;
  const converting = attachments.pending.some(
    ({ phase }) => phase === 'processing'
  );
  const [preview, setPreview] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const [editorHeight, setEditorHeight] = useState(0);
  const resultText = useResultText();
  const keyboard = useKeyboardInset();
  const docked = keyboard !== null;
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [barHeight, setBarHeight] = useState(0);
  const [linkSheet, setLinkSheet] = useState(false);
  // The preview hides the field and shows the post as it will go out.
  const linkOpen = linkSheet && !preview;
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const initialised = useRef(false);

  // One-time init: shared payload and share errors.
  useEffect(() => {
    if (initialised.current) {
      return;
    }
    initialised.current = true;
    const shared = decodeSharePayload(searchParams.get('shared'));
    const shareError = searchParams.get('share_error');
    if (shared) {
      appendShared(shared);
    }
    if (shareError) {
      setShareNotice(
        t(
          'mobile_share_error',
          'Could not receive the files — try adding them with the "+" button'
        )
      );
    } else if (shared?.failed) {
      setShareNotice(
        `${t('mobile_share_failed_files', 'Files that failed to upload: ')}${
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
  }, [appendShared, searchParams, t]);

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
  }, [channels.length, activeIds, setDraft]);

  // The formatting panel sits on the publish button, whatever the button says.
  useEffect(() => {
    if (!bar || typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(() => setBarHeight(bar.offsetHeight));
    observer.observe(bar);
    return () => observer.disconnect();
  }, [bar]);

  // The post is out: back from the preview to an empty text.
  useEffect(() => {
    if (result && !result.failed.length) {
      setPreview(false);
    }
  }, [result]);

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
    [dateValue, setDraft]
  );

  const problem = uploading
    ? t('mobile_wait_for_files', 'Wait for the files to upload')
    : linkOpen
    ? t('mobile_finish_link', 'Press "Done" at the link first')
    : draftProblem(draft);

  if (isLoading) {
    return null;
  }

  if (channels.length === 0) {
    return (
      <div className="flex flex-col gap-[16px] pt-[32px] items-start">
        <h1 className="text-[22px] font-[600]">
          {t('mobile_first_run_title', "Let's start with your first channel")}
        </h1>
        <p className="text-[15px] text-textItemBlur">
          {t(
            'mobile_first_run_hint',
            'Connect Telegram, VK or another channel — then you can post from your phone.'
          )}
        </p>
        <Link
          href="/m/channels"
          className="h-[48px] px-[20px] inline-flex items-center rounded-[12px] bg-btnPrimary text-btnText text-[15px] font-[600]"
        >
          {t('mobile_first_run_cta', 'Connect your first channel')}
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
      onClick={() => {
        // Taken before the editor hides, so nothing below the preview jumps.
        if (value && !preview) {
          setEditorHeight(editorRef.current?.offsetHeight || 0);
        }
        setPreview(value);
      }}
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
      {notices.map((notice) => (
        <div key={notice} className="text-[13px] text-amber-400">
          {notice}
        </div>
      ))}
      {startOver && (
        <div className="flex items-center gap-[12px] text-[13px] text-textItemBlur">
          <div role="status" className="flex-1">
            {t('mobile_added_to_draft', 'Added to the draft')}
          </div>
          <button
            type="button"
            onClick={() => void startOver()}
            className="shrink-0 min-h-[44px] px-[12px] rounded-[8px] border border-newBorder text-newTextColor"
          >
            {t('mobile_start_over', 'Start over')}
          </button>
        </div>
      )}
      <div className="flex gap-[8px]">
        {viewButton(false, t('mobile_view_text', 'Text'))}
        {viewButton(true, t('mobile_view_preview', 'Preview'))}
        {!isEmpty && (
          <button
            type="button"
            onClick={() => void clear()}
            className="shrink-0 h-[44px] px-[8px] text-[14px] text-textItemBlur"
          >
            {t('mobile_clear', 'Clear')}
          </button>
        )}
      </div>
      {/* Hidden, not unmounted: the undo history survives a look at the preview. */}
      <div ref={editorRef} className={clsx(preview && 'hidden')}>
        <MobileEditor
          html={draft.html || ''}
          dockOffset={barHeight}
          onLinkSheet={setLinkSheet}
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
          minHeight={editorHeight}
        />
      )}

      <MobileMediaStrip
        media={draft.media}
        pending={attachments.pending}
        onAdd={attachments.add}
        onRemove={removeMedia}
        onCancel={attachments.cancel}
      />
      {converting && (
        <div className="flex items-center gap-[12px] text-[13px] text-textItemBlur">
          <div role="status" className="flex-1">
            {t(
              'mobile_video_processing',
              'The video is being processed, this can take a few minutes. Do not close the page.'
            )}
          </div>
          <button
            type="button"
            onClick={attachments.cancelProcessing}
            className="shrink-0 min-h-[44px] px-[12px] rounded-[8px] border border-newBorder text-newTextColor"
          >
            {t('mobile_cancel_upload', 'Cancel')}
          </button>
        </div>
      )}
      {attachments.errors.map(({ key, message }) => (
        <div key={key} className="text-[13px] text-amber-400">
          {message}
        </div>
      ))}

      <MobileChannelStrip
        channels={channels}
        selected={draft.selected}
        onToggle={toggleChannel}
      />

      <div className="flex gap-[8px]">
        {scheduleButton('now', t('mobile_schedule_now', 'Now'))}
        {scheduleButton('queue', t('mobile_schedule_queue', 'Queue'))}
        {scheduleButton('date', t('mobile_schedule_date', 'Date'))}
      </div>
      {draft.schedule.type === 'date' && (
        <div className="relative">
          <input
            type="datetime-local"
            value={dateValue}
            onChange={(event) => setDateValue(event.target.value)}
            aria-label={t('mobile_schedule_date', 'Date')}
            className={clsx(
              'block w-full min-w-0 h-[44px] rounded-[10px] bg-newBgColorInner px-[12px]',
              // The browser's own "dd.mm.yyyy" would show through the hint.
              dateValue ? 'text-newTextColor' : 'text-transparent'
            )}
          />
          {!dateValue && (
            <div className="absolute inset-0 flex items-center px-[12px] text-[15px] text-textItemBlur pointer-events-none">
              {t('mobile_date_hint', 'Choose a date and time')}
            </div>
          )}
        </div>
      )}

      {/* Keeps the place of the button, which leaves the flow on the keyboard. */}
      {docked && <div style={{ height: barHeight }} />}
      <div
        ref={setBar}
        data-testid="publish-bar"
        className={clsx(
          'z-[40] flex flex-col gap-[8px] px-[16px] py-[8px] bg-newBgColor',
          docked
            ? 'fixed start-0 end-0'
            : 'sticky bottom-[calc(56px+env(safe-area-inset-bottom))] -mx-[16px]'
        )}
        style={docked ? { bottom: keyboard } : undefined}
      >
        {problem && (uploading || linkOpen || !result) && (
          <div className="text-[13px] text-textItemBlur">{problem}</div>
        )}
        {serverError && (
          <div className="text-[14px] text-amber-400">{serverError}</div>
        )}
        {result && (
          <div
            className={clsx(
              'flex flex-col gap-[4px] text-[14px]',
              docked && 'max-h-[80px] overflow-y-auto'
            )}
          >
            {result.published.length > 0 && (
              <div>{resultText(result)}</div>
            )}
            {result.failed.map((f) => (
              <div key={f.id} className="text-amber-400">
                {`⚠️ ${f.name}: ${f.error}`}
              </div>
            ))}
          </div>
        )}
        <button
          type="button"
          // The keyboard must not close, and the button move, under the finger.
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void send()}
          disabled={!canSend || linkOpen}
          className="h-[52px] rounded-[12px] bg-btnPrimary text-btnText text-[16px] font-[600] disabled:opacity-50"
        >
          {sending
            ? t('mobile_sending', 'Sending…')
            : t('mobile_publish', 'Publish')}
        </button>
      </div>
    </div>
  );
};
