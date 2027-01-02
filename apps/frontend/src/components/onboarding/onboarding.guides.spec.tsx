// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@gitroom/frontend/components/layout/telegram.assistant.button', () => ({
  TelegramAssistantButton: () => <button type="button">Telegram bot</button>,
}));
vi.mock('@gitroom/frontend/components/layout/max.assistant.button', () => ({
  MaxAssistantButton: (): null => null,
}));

import { VariableContextComponent } from '@gitroom/react/helpers/variable.context';
import {
  OnboardingChannelHint,
  OnboardingDoneStep,
} from './onboarding.guides';

// vitest compiles JSX of the context to React.createElement
vi.stubGlobal('React', React);

describe('onboarding guides', () => {
  afterEach(cleanup);

  it('links the Telegram, MAX and VK guides on the blog', () => {
    render(<OnboardingChannelHint />);

    expect(screen.getByRole('link', { name: 'Telegram' }).getAttribute('href')).toBe(
      'https://vezdepost.ru/blog/otlozhennyj-post-v-telegram/'
    );
    expect(screen.getByRole('link', { name: 'MAX' }).getAttribute('href')).toBe(
      'https://vezdepost.ru/blog/otlozhennyj-post-v-max/'
    );
    expect(screen.getByRole('link', { name: 'VK' }).getAttribute('href')).toBe(
      'https://vezdepost.ru/blog/otlozhennye-posty-vk/'
    );
  });

  const open = (
    step: React.ReactNode,
    settings: { siteUrl?: string; supportUrl?: string }
  ) => {
    const { container } = render(
      <VariableContextComponent {...(settings as any)}>
        {step}
      </VariableContextComponent>
    );
    expect(container.innerHTML).not.toMatch(
      settings.siteUrl ? /vezdepost\.ru/ : /example\.test/
    );
    return screen
      .getAllByRole('link')
      .map((link) => [link.textContent, link.getAttribute('href')]);
  };

  it('links the guides of the configured site', () => {
    expect(
      open(<OnboardingChannelHint />, { siteUrl: 'https://example.test/' })
    ).toEqual([
      ['Telegram', 'https://example.test/blog/otlozhennyj-post-v-telegram/'],
      ['MAX', 'https://example.test/blog/otlozhennyj-post-v-max/'],
      ['VK', 'https://example.test/blog/otlozhennye-posty-vk/'],
    ]);
  });

  it.each([undefined, ''])(
    'writes to the Telegram of the author while SUPPORT_URL is %j',
    (supportUrl) => {
      expect(
        open(<OnboardingDoneStep onBack={vi.fn()} onFinish={vi.fn()} />, {
          supportUrl,
        })
      ).toEqual([['Telegram', 'https://t.me/FedrBodr']]);
    }
  );

  it('writes to the configured contact', () => {
    expect(
      open(<OnboardingDoneStep onBack={vi.fn()} onFinish={vi.fn()} />, {
        siteUrl: 'https://example.test',
        supportUrl: 'mailto:help@example.test',
      })
    ).toEqual([['help@example.test', 'mailto:help@example.test']]);
  });

  it('offers the messenger bot and finishes onboarding', () => {
    const onFinish = vi.fn();
    const onBack = vi.fn();
    render(<OnboardingDoneStep onBack={onBack} onFinish={onFinish} />);

    expect(screen.getByRole('button', { name: 'Telegram bot' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Get Started' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
