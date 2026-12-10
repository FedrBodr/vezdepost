import i18next from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import resourcesToBackend from 'i18next-resources-to-backend';
import { initReactI18next } from 'react-i18next/initReactI18next';
import {
  fallbackLng,
  languages,
  defaultNS,
} from './i18n.config';
import { resolveInitialLanguage } from './language.cookie';
const runsOnServerSide = typeof window === 'undefined';
const initialLanguage = runsOnServerSide
  ? undefined
  : resolveInitialLanguage(document.documentElement.lang, document.cookie);

i18next
  .use(initReactI18next)
  .use(LanguageDetector)
  .use(
    resourcesToBackend((language: any, namespace: any) => {
      return import(`./locales/${language}/${namespace}.json`);
    })
  )
  .init({
    supportedLngs: languages,
    fallbackLng,
    lng: initialLanguage,
    fallbackNS: defaultNS,
    defaultNS,
    detection: {
      order: ['cookie', 'header'],
    },
    preload: runsOnServerSide ? languages : [],
  });

export default i18next;
