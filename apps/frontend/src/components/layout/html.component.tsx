'use client';
import { FC, useEffect } from 'react';
import { useTranslationSettings } from '@gitroom/react/translation/get.transation.service.client';
import { getLanguageDirection } from '@gitroom/react/translation/i18n.config';

/** The server sets the first direction; this one follows a changed language. */
export const HtmlComponent: FC = () => {
  const settings = useTranslationSettings();

  useEffect(() => {
    const onLanguageChanged = (language: string) => {
      document.documentElement.setAttribute(
        'dir',
        getLanguageDirection(language)
      );
    };
    settings.on('languageChanged', onLanguageChanged);
    return () => settings.off('languageChanged', onLanguageChanged);
  }, [settings]);

  return null;
};
