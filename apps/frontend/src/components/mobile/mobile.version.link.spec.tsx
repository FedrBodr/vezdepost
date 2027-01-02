// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock(
  '@gitroom/react/translation/get.transation.service.client',
  async () => {
    const { default: ru } = await import(
      '@gitroom/react/translation/locales/ru/translation.json'
    );
    const t = (key: string, fallback: string) =>
      (ru as Record<string, string>)[key] || fallback;
    return { useT: () => t };
  }
);

import { MobileVersionLink } from './mobile.version.link';

beforeEach(cleanup);

describe('MobileVersionLink', () => {
  it('renders nothing while the mobile route is disabled', () => {
    const { container } = render(<MobileVersionLink enabled={false} />);
    expect(container.innerHTML).toBe('');
  });

  it('links to /m when enabled', () => {
    render(<MobileVersionLink enabled />);
    expect(
      screen
        .getByRole('link', { name: 'Мобильная версия' })
        .getAttribute('href')
    ).toBe('/m');
  });

  it('stays on one line', () => {
    render(<MobileVersionLink enabled />);
    expect(
      screen.getByRole('link', { name: 'Мобильная версия' }).className
    ).toContain('whitespace-nowrap');
  });
});
