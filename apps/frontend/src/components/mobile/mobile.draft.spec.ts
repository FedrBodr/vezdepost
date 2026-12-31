// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearDraft,
  DRAFT_MAX_AGE_MS,
  draftKey,
  loadDraft,
  saveDraft,
  StoredDraft,
  sweepDrafts,
} from './mobile.draft';

const NOW = 1_800_000_000_000;
const KEY = draftKey('user-1', 'org-1');
const draft = (patch: Partial<StoredDraft> = {}): StoredDraft => ({
  v: 1,
  savedAt: NOW,
  text: 'Привет',
  html: '<p><strong>Привет</strong></p>',
  media: [{ id: 'm1', path: '/a.jpg' }],
  schedule: 'date',
  dateValue: '2099-01-02T10:30',
  processing: ['m2'],
  interrupted: 1,
  ...patch,
});

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('mobile draft storage', () => {
  it('gives back what was saved', () => {
    saveDraft(KEY, draft({ sending: true }));
    expect(loadDraft(KEY, NOW)).toEqual(draft({ sending: true }));
    clearDraft(KEY);
    expect(loadDraft(KEY, NOW)).toBeNull();
  });

  it('keeps drafts of other people and organisations apart', () => {
    saveDraft(KEY, draft());
    expect(loadDraft(draftKey('user-2', 'org-1'), NOW)).toBeNull();
    expect(loadDraft(draftKey('user-1', 'org-2'), NOW)).toBeNull();
  });

  it('does not keep an empty draft', () => {
    saveDraft(KEY, draft());
    saveDraft(
      KEY,
      draft({ text: ' ', html: '', media: [], processing: [], interrupted: 0 })
    );
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('ignores what it cannot read', () => {
    for (const raw of [
      '{broken',
      'null',
      JSON.stringify({ ...draft(), v: 2 }),
      JSON.stringify({ ...draft(), media: 'x' }),
      JSON.stringify({ ...draft(), text: 5 }),
    ]) {
      localStorage.setItem(KEY, raw);
      expect(loadDraft(KEY, NOW)).toBeNull();
    }
  });

  it('forgets a draft after 30 days', () => {
    saveDraft(KEY, draft());
    expect(loadDraft(KEY, NOW + DRAFT_MAX_AGE_MS)).not.toBeNull();
    expect(loadDraft(KEY, NOW + DRAFT_MAX_AGE_MS + 1)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('sweeps expired drafts of everybody and nothing else', () => {
    const other = draftKey('user-2', 'org-2');
    saveDraft(other, draft({ savedAt: NOW - DRAFT_MAX_AGE_MS - 1 }));
    saveDraft(KEY, draft());
    localStorage.setItem('vz-mobile-channels', '["vk-1"]');
    sweepDrafts(NOW);
    expect(localStorage.getItem(other)).toBeNull();
    expect(localStorage.getItem(KEY)).not.toBeNull();
    expect(localStorage.getItem('vz-mobile-channels')).toBe('["vk-1"]');
  });

  it('never throws when the storage is closed', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(loadDraft(KEY, NOW)).toBeNull();
    expect(() => saveDraft(KEY, draft())).not.toThrow();
    expect(() => clearDraft(KEY)).not.toThrow();
    expect(() => sweepDrafts(NOW)).not.toThrow();
  });
});
