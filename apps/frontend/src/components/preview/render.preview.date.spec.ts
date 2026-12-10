import { describe, expect, it } from 'vitest';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { formatPreviewDate } from './render.preview.date';

dayjs.extend(utc);

describe('formatPreviewDate', () => {
  const date = '2026-12-25T10:30:00.000Z';

  it('keeps the previous English format', () => {
    expect(formatPreviewDate(date, 'en')).toBe(
      dayjs.utc(date).local().format('MMMM D, YYYY h:mm A')
    );
  });

  it('uses Russian month names for Russian', () => {
    expect(formatPreviewDate(date, 'ru')).toMatch(/25 декабря 2026/);
  });
});
