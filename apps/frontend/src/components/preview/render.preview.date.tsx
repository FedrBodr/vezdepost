'use client';

import { FC } from 'react';
import dayjs from 'dayjs';
// Same locale list as launches/calendar.tsx: keep both in sync with i18n.config.
import 'dayjs/locale/en';
import 'dayjs/locale/he';
import 'dayjs/locale/ru';
import 'dayjs/locale/zh';
import 'dayjs/locale/fr';
import 'dayjs/locale/es';
import 'dayjs/locale/pt';
import 'dayjs/locale/de';
import 'dayjs/locale/it';
import 'dayjs/locale/ja';
import 'dayjs/locale/ko';
import 'dayjs/locale/ar';
import 'dayjs/locale/tr';
import 'dayjs/locale/vi';
import utc from 'dayjs/plugin/utc';
import localizedFormat from 'dayjs/plugin/localizedFormat';
import { useTranslation } from 'react-i18next';
dayjs.extend(utc);
dayjs.extend(localizedFormat);

// 'LLL' in English is exactly the previous 'MMMM D, YYYY h:mm A' output,
// other languages get their own month names and word order.
export const formatPreviewDate = (date: string, language: string) =>
  dayjs.utc(date).local().locale(language).format('LLL');

export const RenderPreviewDate: FC<{ date: string }> = ({ date }) => {
  const { i18n } = useTranslation();
  return <>{formatPreviewDate(date, i18n.resolvedLanguage || 'en')}</>;
};
