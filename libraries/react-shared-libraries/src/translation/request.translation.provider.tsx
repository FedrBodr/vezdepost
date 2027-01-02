'use client';

import React, { FC, ReactNode } from 'react';
import type { i18n } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import i18next from './i18next';

// One per language, not per request: they only read the shared texts.
const serverInstances = new Map<string, i18n>();

/**
 * The server has one i18next for every visitor, and it does not know whose
 * page it renders: without an own instance the page leaves it in English and
 * the browser has to replace the text. In the browser i18next already starts
 * in the language of the page (see i18next.ts).
 */
const instanceFor = (language: string): i18n => {
  if (typeof window !== 'undefined') {
    return i18next;
  }
  const existing = serverInstances.get(language);
  if (existing) {
    return existing;
  }
  const created = i18next.cloneInstance({ lng: language });
  serverInstances.set(language, created);
  return created;
};

export const RequestTranslationProvider: FC<{
  language: string;
  children: ReactNode;
}> = ({ language, children }) => (
  <I18nextProvider i18n={instanceFor(language)}>{children}</I18nextProvider>
);
