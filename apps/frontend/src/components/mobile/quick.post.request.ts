import i18next from '@gitroom/react/translation/i18next';

export type QuickPostMedia = { id: string; path: string };
export type QuickPostSchedule =
  | { type: 'now' }
  | { type: 'queue' }
  | { type: 'date'; date: string };
export type QuickPostDraft = {
  text: string;
  /** Formatted body from the phone editor; '' when there is none. */
  html?: string;
  media: QuickPostMedia[];
  selected: string[];
  schedule: QuickPostSchedule;
};

export const emptyDraft = (): QuickPostDraft => ({
  text: '',
  html: '',
  media: [],
  selected: [],
  schedule: { type: 'now' },
});

/** Reason, in the language of the interface, the draft cannot be sent, or null when it can. */
export const draftProblem = (draft: QuickPostDraft): string | null => {
  if (!draft.text.trim() && draft.media.length === 0) {
    return i18next.t('mobile_problem_empty', 'Add text or a photo');
  }
  if (draft.selected.length === 0) {
    return i18next.t(
      'mobile_problem_no_channel',
      'Choose at least one channel'
    );
  }
  if (draft.schedule.type === 'date' && !draft.schedule.date) {
    return i18next.t('mobile_problem_no_date', 'Choose a date');
  }
  return null;
};

export const toQuickPostBody = (draft: QuickPostDraft) => ({
  text: draft.text,
  ...(draft.html ? { html: draft.html } : {}),
  media: draft.media.map(({ id, path }) => ({ id, path })),
  integrationIds: draft.selected,
  schedule:
    draft.schedule.type === 'date'
      ? { type: 'date' as const, date: draft.schedule.date }
      : { type: draft.schedule.type },
});

/** datetime-local gives local wall time without a zone; the API wants ISO. */
export const localDateTimeToIso = (value: string) =>
  new Date(value).toISOString();
