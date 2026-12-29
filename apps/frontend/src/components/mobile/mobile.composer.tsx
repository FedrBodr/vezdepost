'use client';

import React, {
  createContext,
  Dispatch,
  FC,
  ReactNode,
  SetStateAction,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useMobileAttachments } from '@gitroom/frontend/components/mobile/use.mobile.attachments';
import { useMobileGoal } from '@gitroom/frontend/components/mobile/use.mobile.goal';
import {
  draftProblem,
  emptyDraft,
  localDateTimeToIso,
  QuickPostDraft,
  QuickPostMedia,
  toQuickPostBody,
} from '@gitroom/frontend/components/mobile/quick.post.request';
import type { PreviewChannel } from '@gitroom/frontend/components/mobile/quick.post.preview';

const CHANNELS_KEY = 'vz-mobile-channels';

export type Channel = PreviewChannel & {
  picture: string;
  disabled: boolean;
  refreshNeeded: boolean;
  inBetweenSteps: boolean;
};

export type Result = {
  published: { id: string; name: string }[];
  failed: { id: string; name: string; error: string }[];
};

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

type MobileComposer = {
  draft: QuickPostDraft;
  setDraft: Dispatch<SetStateAction<QuickPostDraft>>;
  dateValue: string;
  setDateValue: (value: string) => void;
  attachments: ReturnType<typeof useMobileAttachments>;
  removeMedia: (id: string) => void;
  toggleChannel: (id: string) => void;
  canSend: boolean;
  sending: boolean;
  result: Result | null;
  serverError: string | null;
  send: () => Promise<void>;
};

const MobileComposerContext = createContext<MobileComposer | null>(null);

/**
 * The post being written on the phone. It lives above the tabs of /m: opening
 * "Посты" or "Каналы" neither loses the text nor tears an upload, and the
 * answer to a send is handled whatever tab is open.
 */
export const MobileComposerProvider: FC<{ children: ReactNode }> = ({
  children,
}) => {
  const t = useT();
  const fetch = useFetch();
  const goal = useMobileGoal();
  const [draft, setDraft] = useState<QuickPostDraft>(() => ({
    ...emptyDraft(),
    selected: readStoredChannels(),
  }));
  const [dateValue, setDateText] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const addMedia = useCallback(
    (media: QuickPostMedia) =>
      setDraft((current) => ({
        ...current,
        media: [...current.media, media],
      })),
    []
  );
  const attachments = useMobileAttachments(addMedia);
  const { pending, clearErrors } = attachments;

  // Only from the post: a ready file may already belong to a published one,
  // and cancelling it on the server would erase it from the disk.
  const removeMedia = useCallback(
    (id: string) =>
      setDraft((current) => ({
        ...current,
        media: current.media.filter((m) => m.id !== id),
      })),
    []
  );

  const toggleChannel = useCallback((id: string) => {
    setDraft((current) => {
      const selected = current.selected.includes(id)
        ? current.selected.filter((x) => x !== id)
        : [...current.selected, id];
      storeChannels(selected);
      return { ...current, selected };
    });
  }, []);

  const setDateValue = useCallback((value: string) => {
    setDateText(value);
    setDraft((current) => ({
      ...current,
      schedule: { type: 'date', date: value ? localDateTimeToIso(value) : '' },
    }));
  }, []);

  const canSend = !draftProblem(draft) && !sending && pending.length === 0;

  const send = useCallback(async () => {
    if (!canSend || inFlight.current) {
      return;
    }
    inFlight.current = true;
    setSending(true);
    setServerError(null);
    setResult(null);
    const failed = t(
      'mobile_send_failed',
      'Не удалось отправить, попробуйте ещё раз'
    );
    try {
      const response = await fetch('/posts/quick', {
        method: 'POST',
        body: JSON.stringify(toQuickPostBody(draft)),
      });
      if (!response.ok) {
        const body =
          response.status === 400
            ? await response.json().catch(() => ({}))
            : {};
        setServerError(
          typeof body?.message === 'string' ? body.message : failed
        );
        return;
      }
      const outcome = (await response.json()) as Result;
      setResult(outcome);
      goal('mobile_quick_post_sent');
      if (outcome.failed.length === 0) {
        setDraft((current) => ({
          ...emptyDraft(),
          selected: current.selected,
        }));
        setDateText('');
        clearErrors();
      } else {
        // A retry must only go to the channels that did not get the post.
        const failedIds = new Set(outcome.failed.map((f) => f.id));
        const selected = draft.selected.filter((id) => failedIds.has(id));
        storeChannels(selected);
        setDraft((current) => ({ ...current, selected }));
      }
    } catch {
      setServerError(failed);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }, [canSend, clearErrors, draft, fetch, goal, t]);

  const value = useMemo(
    () => ({
      draft,
      setDraft,
      dateValue,
      setDateValue,
      attachments,
      removeMedia,
      toggleChannel,
      canSend,
      sending,
      result,
      serverError,
      send,
    }),
    [
      draft,
      dateValue,
      setDateValue,
      attachments,
      removeMedia,
      toggleChannel,
      canSend,
      sending,
      result,
      serverError,
      send,
    ]
  );
  return (
    <MobileComposerContext.Provider value={value}>
      {children}
    </MobileComposerContext.Provider>
  );
};

export const useMobileComposer = () => {
  const composer = useContext(MobileComposerContext);
  if (!composer) {
    throw new Error('useMobileComposer needs MobileComposerProvider');
  }
  return composer;
};
