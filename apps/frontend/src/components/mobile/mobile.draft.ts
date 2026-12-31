import type { QuickPostMedia } from '@gitroom/frontend/components/mobile/quick.post.request';

/** The unsent phone post as kept in the browser. */
export type StoredDraft = {
  v: 1;
  savedAt: number;
  text: string;
  html: string;
  media: QuickPostMedia[];
  schedule: 'now' | 'queue' | 'date';
  /** Value of the datetime-local field. */
  dateValue: string;
  /** Media ids the server is still converting. */
  processing: string[];
  /** Files that had not reached the server; a page cannot send them again. */
  interrupted: number;
  /** A send whose outcome is not known: the post may be out. */
  sending?: boolean;
};

export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const PREFIX = 'vz-mobile-draft:';

export const draftKey = (userId: string, orgId: string) =>
  `${PREFIX}${userId}:${orgId}`;

const isMedia = (media: any): media is QuickPostMedia =>
  typeof media?.id === 'string' && typeof media?.path === 'string';

const parseDraft = (raw: string | null): StoredDraft | null => {
  try {
    const draft = JSON.parse(raw || 'null');
    return draft?.v === 1 &&
      typeof draft.savedAt === 'number' &&
      typeof draft.text === 'string' &&
      typeof draft.html === 'string' &&
      typeof draft.dateValue === 'string' &&
      ['now', 'queue', 'date'].includes(draft.schedule) &&
      Array.isArray(draft.media) &&
      draft.media.every(isMedia) &&
      Array.isArray(draft.processing)
      ? draft
      : null;
  } catch {
    return null;
  }
};

const isExpired = (draft: StoredDraft, now: number) =>
  now - draft.savedAt > DRAFT_MAX_AGE_MS;

export const clearDraft = (key: string) => {
  try {
    localStorage.removeItem(key);
  } catch {
    // Private mode may block storage; then nothing was kept either.
  }
};

export const loadDraft = (
  key: string,
  now = Date.now()
): StoredDraft | null => {
  try {
    const draft = parseDraft(localStorage.getItem(key));
    if (draft && isExpired(draft, now)) {
      clearDraft(key);
      return null;
    }
    return draft;
  } catch {
    return null;
  }
};

export const saveDraft = (key: string, draft: StoredDraft) => {
  if (
    !draft.text.trim() &&
    !draft.media.length &&
    !draft.processing.length &&
    !draft.interrupted
  ) {
    clearDraft(key);
    return;
  }
  try {
    localStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // Storage is full or closed; the post stays on the screen only.
  }
};

/** Drafts of everybody who used this phone, once they are too old. */
export const sweepDrafts = (now = Date.now()) => {
  try {
    Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .forEach((key) => {
        const draft = parseDraft(localStorage.getItem(key));
        if (!draft || isExpired(draft, now)) {
          clearDraft(key);
        }
      });
  } catch {
    // Nothing to sweep without storage.
  }
};
