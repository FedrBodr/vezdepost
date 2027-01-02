'use client';

import React, {
  createContext,
  Dispatch,
  FC,
  ReactNode,
  SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import {
  draftKey,
  loadDraft,
  saveDraft,
  StoredDraft,
  sweepDrafts,
} from '@gitroom/frontend/components/mobile/mobile.draft';
import { textToEditorHtml } from '@gitroom/frontend/components/mobile/mobile.editor';
import { useMobileAttachments } from '@gitroom/frontend/components/mobile/use.mobile.attachments';
import { useMobileGoal } from '@gitroom/frontend/components/mobile/use.mobile.goal';
import {
  draftProblem,
  emptyDraft,
  localDateTimeToIso,
  QuickPostDraft,
  QuickPostMedia,
  QuickPostSchedule,
  toQuickPostBody,
} from '@gitroom/frontend/components/mobile/quick.post.request';

const CHANNELS_KEY = 'vz-mobile-channels';

export type Result = {
  published: { id: string; name: string }[];
  failed: { id: string; name: string; error: string }[];
  /** What was asked for; the draft itself is emptied after a success. */
  schedule: QuickPostSchedule;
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

const removeFrom = (
  setDraft: Dispatch<SetStateAction<QuickPostDraft>>,
  id: string
) =>
  setDraft((current) => ({
    ...current,
    media: current.media.filter((m) => m.id !== id),
  }));

type Shared = { text?: string; media?: QuickPostMedia[] };

type MobileComposer = {
  draft: QuickPostDraft;
  setDraft: Dispatch<SetStateAction<QuickPostDraft>>;
  dateValue: string;
  setDateValue: (value: string) => void;
  attachments: ReturnType<typeof useMobileAttachments>;
  removeMedia: (id: string) => void;
  toggleChannel: (id: string) => void;
  isEmpty: boolean;
  canSend: boolean;
  sending: boolean;
  result: Result | null;
  serverError: string | null;
  send: () => Promise<void>;
  /** What happened to the draft while the page was away. */
  notices: string[];
  /** The library has not confirmed the restored files yet. */
  checkingMedia: boolean;
  appendShared: (shared: Shared) => void;
  /** Only after something was shared into a draft that was not empty. */
  startOver: (() => Promise<void>) | null;
  clear: () => Promise<void>;
};

const SAVE_DELAY_MS = 500;
// nginx gave up on the backend, which may still have taken the post.
const UNKNOWN_OUTCOME = [502, 504];

const MobileComposerContext = createContext<MobileComposer | null>(null);

/** Turns a stored draft back into the state of the screen. */
const restore = (stored: StoredDraft | null) => {
  // A date that has passed is emptied, not replaced by "now": the post must
  // not go out at once because the draft waited too long.
  const dateValue =
    stored && new Date(stored.dateValue).getTime() > Date.now()
      ? stored.dateValue
      : '';
  const draft: QuickPostDraft = {
    ...emptyDraft(),
    ...(stored
      ? {
          text: stored.text,
          html: stored.html,
          media: stored.media,
          schedule:
            stored.schedule === 'date'
              ? {
                  type: 'date',
                  date: dateValue ? localDateTimeToIso(dateValue) : '',
                }
              : { type: stored.schedule },
        }
      : {}),
    selected: readStoredChannels(),
  };
  return { draft, dateValue };
};

const hasContent = (draft: QuickPostDraft) =>
  !!draft.text.trim() || draft.media.length > 0;

const Composer: FC<{ storageKey: string | null; children: ReactNode }> = ({
  storageKey,
  children,
}) => {
  const t = useT();
  const fetch = useFetch();
  const goal = useMobileGoal();
  // Read once, before anything can be written: the provider only ever mounts
  // in the browser, with the user already known.
  const [stored] = useState(() => (storageKey ? loadDraft(storageKey) : null));
  const [restored] = useState(() => restore(stored));
  const [draft, setDraft] = useState(restored.draft);
  const [dateValue, setDateText] = useState(restored.dateValue);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [checkingMedia, setCheckingMedia] = useState(!!stored?.media.length);
  const [cutOff, setCutOff] = useState(!!stored?.sending);
  const [unfinished, setUnfinished] = useState(!!stored?.interrupted);
  const [mediaGone, setMediaGone] = useState(false);
  const [added, setAdded] = useState<Shared | null>(null);
  const inFlight = useRef(false);
  // Outlives a failed request: until the server gives a clear answer the post
  // may be out, and the next visit has to say so.
  const mayBeSent = useRef(!!stored?.sending);

  const addMedia = useCallback(
    (media: QuickPostMedia) =>
      setDraft((current) => ({
        ...current,
        media: [...current.media, media],
      })),
    []
  );
  const files = useMobileAttachments(addMedia);
  const { add: addFiles } = files;
  // The person is adding the lost file again, the reminder has done its work.
  const add = useCallback(
    (picked: File[]) => {
      if (picked.length) {
        setUnfinished(false);
      }
      addFiles(picked);
    },
    [addFiles]
  );
  const attachments = useMemo(() => ({ ...files, add }), [files, add]);
  const { pending, clearErrors, cancelAll, resume } = attachments;
  const processing = pending
    .filter(({ phase, mediaId }) => phase === 'processing' && mediaId)
    .map(({ mediaId }) => mediaId)
    .join(',');
  const interrupted = pending.filter(
    ({ phase }) => phase !== 'processing'
  ).length;

  // What a write right now would store; also read by the send that finishes
  // after this component is gone.
  const latest = useRef({ draft, dateValue, processing, interrupted });
  useLayoutEffect(() => {
    latest.current = { draft, dateValue, processing, interrupted };
  }, [draft, dateValue, processing, interrupted]);

  const save = useCallback(() => {
    if (!storageKey) {
      return;
    }
    const now = latest.current;
    saveDraft(storageKey, {
      v: 1,
      savedAt: Date.now(),
      text: now.draft.text,
      html: now.draft.html || '',
      media: now.draft.media,
      schedule: now.draft.schedule.type,
      dateValue: now.dateValue,
      processing: now.processing ? now.processing.split(',') : [],
      interrupted: now.interrupted,
      ...(mayBeSent.current ? { sending: true } : {}),
    });
  }, [storageKey]);

  // Changes the post and the storage together, without waiting for a render.
  const replace = useCallback(
    (next: QuickPostDraft, nextDate: string) => {
      latest.current = {
        ...latest.current,
        draft: next,
        dateValue: nextDate,
      };
      setDraft(next);
      setDateText(nextDate);
      save();
    },
    [save]
  );

  useEffect(() => {
    const timer = setTimeout(save, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draft, dateValue, processing, interrupted, save]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        save();
      }
    };
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onHide);
      save();
    };
  }, [save]);

  // Once per page load: the library may have changed since the draft was
  // kept, and the address of a file is the server's to give.
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current) {
      return;
    }
    checked.current = true;
    sweepDrafts();
    stored?.processing.forEach(resume);
    const check = async ({ id }: QuickPostMedia) => {
      const response = await fetch(`/media/${id}/status`).catch(
        (): null => null
      );
      const media = response?.ok
        ? await response.json().catch((): null => null)
        : null;
      const gone = response?.status === 404 || media?.status === 'failed';
      const converting = media?.status === 'processing';
      if (gone) {
        setMediaGone(true);
      }
      if (converting) {
        resume(id);
      }
      if (gone || converting) {
        removeFrom(setDraft, id);
      } else if (typeof media?.path === 'string') {
        setDraft((current) => ({
          ...current,
          media: current.media.map((item) =>
            item.id === id ? { id, path: media.path } : item
          ),
        }));
      }
    };
    if (stored?.media.length) {
      void Promise.all(stored.media.map(check)).then(() =>
        setCheckingMedia(false)
      );
    }
  }, [fetch, resume, stored]);

  // Only from the post: a ready file may already belong to a published one,
  // and cancelling it on the server would erase it from the disk.
  const removeMedia = useCallback(
    (id: string) => removeFrom(setDraft, id),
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

  /** Nothing is left of the old post except the chosen channels. */
  const reset = useCallback(
    (shared: Shared = {}) => {
      cancelAll();
      latest.current = { ...latest.current, processing: '', interrupted: 0 };
      mayBeSent.current = false;
      setCutOff(false);
      setUnfinished(false);
      setMediaGone(false);
      setAdded(null);
      setServerError(null);
      clearErrors();
      replace(
        {
          ...emptyDraft(),
          text: shared.text || '',
          html: textToEditorHtml(shared.text || ''),
          media: shared.media || [],
          selected: latest.current.draft.selected,
        },
        ''
      );
    },
    [cancelAll, clearErrors, replace]
  );

  const appendShared = useCallback((shared: Shared) => {
    if (!shared.text && !shared.media?.length) {
      return;
    }
    const { draft: current, processing: converting } = latest.current;
    // The screen shares before the effect that resumes stored conversions.
    const waiting = !checked.current && !!stored?.processing.length;
    if (hasContent(current) || converting || waiting) {
      setAdded(shared);
    }
    const media = shared.media || [];
    setDraft((now) => ({
      ...now,
      text: [now.text, shared.text].filter(Boolean).join('\n'),
      html: `${now.html || ''}${textToEditorHtml(shared.text || '')}`,
      media: [...now.media, ...media],
    }));
  }, [stored]);

  const startOver = useCallback(async () => {
    if (
      added &&
      (await deleteDialog(
        t(
          'mobile_start_over_confirm',
          'The previous draft will be deleted. Only what you just shared will stay.'
        ),
        t('mobile_start_over', 'Start over')
      ))
    ) {
      reset(added);
    }
  }, [added, reset, t]);

  const clear = useCallback(async () => {
    if (
      await deleteDialog(
        t('mobile_clear_confirm', 'Delete the text and files of this draft?'),
        t('mobile_clear', 'Clear')
      )
    ) {
      reset();
    }
  }, [reset, t]);

  const canSend =
    !draftProblem(draft) && !sending && !checkingMedia && !pending.length;

  const send = useCallback(async () => {
    if (!canSend || inFlight.current) {
      return;
    }
    inFlight.current = true;
    setSending(true);
    setServerError(null);
    setResult(null);
    setCutOff(false);
    const wasUncertain = mayBeSent.current;
    mayBeSent.current = true;
    save();
    const failed = t(
      'mobile_send_failed',
      'Could not send, please try again'
    );
    try {
      const response = await fetch('/posts/quick', {
        method: 'POST',
        body: JSON.stringify(toQuickPostBody(draft)),
        // 402 and 406 open a payment dialog; the post certainly did not go out
        alwaysAnswer: true,
      });
      if (UNKNOWN_OUTCOME.includes(response.status)) {
        throw new Error('unknown outcome');
      }
      if (!response.ok) {
        const body =
          response.status === 400
            ? await response.json().catch(() => ({}))
            : {};
        // This attempt did not go out; an earlier one still may have.
        mayBeSent.current = wasUncertain;
        save();
        setServerError(
          typeof body?.message === 'string' ? body.message : failed
        );
        return;
      }
      const outcome = (await response.json()) as Omit<Result, 'schedule'>;
      setResult({ ...outcome, schedule: draft.schedule });
      goal('mobile_quick_post_sent');
      if (outcome.failed.length === 0) {
        reset();
      } else {
        // A retry must only go to the channels that did not get the post.
        const failedIds = new Set(outcome.failed.map((f) => f.id));
        const selected = draft.selected.filter((id) => failedIds.has(id));
        storeChannels(selected);
        mayBeSent.current = false;
        replace(
          { ...latest.current.draft, selected },
          latest.current.dateValue
        );
      }
    } catch {
      setServerError(
        t(
          'mobile_send_unknown',
          'Check the "Posts" tab: the post may have been sent'
        )
      );
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }, [canSend, draft, fetch, goal, replace, reset, save, t]);

  const notices = useMemo(
    () => [
      ...(cutOff
        ? [
            t(
              'mobile_draft_cut_off',
              'Sending was interrupted last time. Check the "Posts" tab: the post may have been sent'
            ),
          ]
        : []),
      ...(unfinished
        ? [
            t(
              'mobile_draft_unfinished',
              'The file did not finish uploading — add it again'
            ),
          ]
        : []),
      ...(mediaGone
        ? [t('mobile_draft_media_gone', 'The file was deleted from the media library')]
        : []),
    ],
    [cutOff, mediaGone, t, unfinished]
  );

  const value = useMemo(
    () => ({
      draft,
      setDraft,
      dateValue,
      setDateValue,
      attachments,
      removeMedia,
      toggleChannel,
      isEmpty: !hasContent(draft) && !attachments.pending.length,
      canSend,
      sending,
      result,
      serverError,
      send,
      notices,
      checkingMedia,
      appendShared,
      startOver: added ? startOver : null,
      clear,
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
      notices,
      checkingMedia,
      appendShared,
      added,
      startOver,
      clear,
    ]
  );
  return (
    <MobileComposerContext.Provider value={value}>
      {children}
    </MobileComposerContext.Provider>
  );
};

/**
 * The post being written on the phone. It lives above the tabs of /m: opening
 * "Посты" or "Каналы" neither loses the text nor tears an upload, and the
 * answer to a send is handled whatever tab is open. A copy in the browser
 * brings it back after a reload.
 */
export const MobileComposerProvider: FC<{ children: ReactNode }> = ({
  children,
}) => {
  const user = useUser();
  const storageKey = user ? draftKey(user.id, user.orgId) : null;
  return (
    // The key keeps drafts of two organisations from mixing.
    <Composer key={storageKey} storageKey={storageKey}>
      {children}
    </Composer>
  );
};

export const useMobileComposer = () => {
  const composer = useContext(MobileComposerContext);
  if (!composer) {
    throw new Error('useMobileComposer needs MobileComposerProvider');
  }
  return composer;
};
