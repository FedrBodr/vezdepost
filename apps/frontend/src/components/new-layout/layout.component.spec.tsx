// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SWRConfig } from 'swr';

const { named, wrapper } = vi.hoisted(() => ({
  named: (name: string) => (props: any) =>
    <i data-testid={name} data-compact={String(!!props.compact)} />,
  wrapper: ({ children }: any) => <>{children}</>,
}));
vi.mock('next/font/google', () => ({
  Plus_Jakarta_Sans: () => ({ className: '' }),
}));
vi.mock('next/dynamic', () => ({ default: () => named('mode') }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/launches',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => async () => ({
    json: async () => ({ id: 'user-1', orgId: 'org-1', tier: 'PRO' }),
  }),
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({ backendUrl: '', isGeneral: true }),
}));
vi.mock('@copilotkit/react-core', () => ({ CopilotKit: wrapper }));
vi.mock('@gitroom/react/helpers/mantine.wrapper', () => ({
  MantineWrapper: wrapper,
}));
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  ContextWrapper: wrapper,
}));
vi.mock('@gitroom/frontend/components/layout/check.payment', () => ({
  CheckPayment: wrapper,
}));
vi.mock('@gitroom/react/sentry/initialize.sentry.client', () => ({
  setSentryUser: vi.fn(),
}));
vi.mock('@gitroom/frontend/components/layout/use.personal.streak', () => ({
  useUserTimezoneSync: vi.fn(),
}));
vi.mock('@gitroom/frontend/components/new-layout/logo', () => ({
  Logo: named('logo'),
}));
vi.mock('@gitroom/frontend/components/layout/legal.requisites', () => ({
  LegalRequisites: named('legal'),
}));
vi.mock('@gitroom/frontend/components/layout/source.code.link', () => ({
  SourceCodeLink: named('source'),
}));
vi.mock('@gitroom/frontend/components/layout/top.tip', () => ({
  ToolTip: named('tooltip'),
}));
vi.mock('@gitroom/frontend/components/media/media.component', () => ({
  ShowMediaBoxModal: named('media'),
}));
vi.mock(
  '@gitroom/frontend/components/launches/helpers/linkedin.component',
  () => ({ ShowLinkedinCompany: named('linkedin') })
);
vi.mock(
  '@gitroom/frontend/components/launches/helpers/media.settings.component',
  () => ({ MediaSettingsLayout: named('media-settings') })
);
vi.mock('@gitroom/react/toaster/toaster', () => ({
  Toaster: named('toaster'),
}));
vi.mock(
  '@gitroom/frontend/components/post-url-selector/post.url.selector',
  () => ({ ShowPostSelector: named('post-selector') })
);
vi.mock('@gitroom/frontend/components/layout/new.subscription', () => ({
  NewSubscription: named('subscription'),
}));
vi.mock('@gitroom/frontend/components/layout/support', () => ({
  Support: named('support'),
}));
vi.mock('@gitroom/frontend/components/layout/continue.provider', () => ({
  ContinueProvider: named('continue'),
}));
vi.mock('@gitroom/frontend/components/layout/authenticated.app.opened', () => ({
  AuthenticatedAppOpened: named('opened'),
}));
vi.mock('@gitroom/frontend/components/layout/impersonate', () => ({
  Impersonate: named('impersonate'),
}));
vi.mock('@gitroom/frontend/components/layout/announcement.banner', () => ({
  AnnouncementBanner: named('banner'),
}));
vi.mock('@gitroom/frontend/components/layout/title', () => ({
  Title: named('title'),
}));
vi.mock('@gitroom/frontend/components/layout/top.menu', () => ({
  TopMenu: named('menu'),
}));
vi.mock('@gitroom/frontend/components/layout/language.component', () => ({
  LanguageComponent: named('language'),
}));
vi.mock(
  '@gitroom/frontend/components/layout/chrome.extension.component',
  () => ({ ChromeExtensionComponent: named('extension') })
);
vi.mock(
  '@gitroom/frontend/components/notifications/notification.component',
  () => ({ default: named('notifications') })
);
vi.mock('@gitroom/frontend/components/layout/organization.selector', () => ({
  OrganizationSelector: named('organizations'),
}));
vi.mock('@gitroom/frontend/components/layout/streak.component', () => ({
  StreakComponent: named('streak'),
}));
vi.mock(
  '@gitroom/frontend/components/layout/telegram.assistant.button',
  () => ({ TelegramAssistantButton: named('telegram') })
);
vi.mock('@gitroom/frontend/components/mobile/mobile.version.link', () => ({
  MobileVersionLink: named('mobile-version'),
}));
vi.mock('@gitroom/frontend/components/layout/max.assistant.button', () => ({
  MaxAssistantButton: named('max'),
}));
vi.mock('@gitroom/frontend/components/layout/pre-condition.component', () => ({
  PreConditionComponent: named('pre-condition'),
}));
vi.mock('@gitroom/frontend/components/layout/team.invite', () => ({
  TeamInvite: named('team-invite'),
}));
vi.mock(
  '@gitroom/frontend/components/new-layout/sentry.feedback.component',
  () => ({ AttachToFeedbackIcon: named('feedback') })
);
vi.mock('@gitroom/frontend/components/billing/first.billing.component', () => ({
  FirstBillingComponent: named('billing'),
}));
vi.mock('@gitroom/frontend/components/layout/gtm.component', () => ({
  TrialTracker: named('trial'),
}));

import { LayoutComponent } from './layout.component';

// vitest compiles JSX of the page to React.createElement
vi.stubGlobal('React', React);

const open = async () => {
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <LayoutComponent mobileRouteEnabled>page</LayoutComponent>
    </SWRConfig>
  );
  await screen.findByTestId('title');
};
const hiddenOnPhone = (element: Element) =>
  !!element.closest('.mobile\\:hidden');
const phoneRow = (element: Element) =>
  element.closest('.hidden.mobile\\:flex');

afterEach(cleanup);

describe('the top bar on a phone', () => {
  it.each(['mobile-version', 'telegram', 'max'])(
    'moves %s from the first line to a second one',
    async (name) => {
      await open();
      const [first, second, ...rest] = screen.getAllByTestId(name);
      expect(rest).toEqual([]);
      expect(hiddenOnPhone(first)).toBe(true);
      expect(phoneRow(first)).toBeNull();
      expect(hiddenOnPhone(second)).toBe(false);
      expect(phoneRow(second)).not.toBeNull();
    }
  );

  it('keeps one second line, with the bots as icons', async () => {
    await open();
    const rows = ['mobile-version', 'telegram', 'max'].map((name) =>
      phoneRow(screen.getAllByTestId(name)[1])
    );
    expect(new Set(rows).size).toBe(1);
    for (const name of ['telegram', 'max']) {
      expect(
        screen.getAllByTestId(name).map((bot) => bot.dataset.compact)
      ).toEqual(['false', 'true']);
    }
  });

  it('leaves only what fits in the first line', async () => {
    await open();
    for (const name of ['extension', 'feedback']) {
      expect(hiddenOnPhone(screen.getByTestId(name))).toBe(true);
    }
    for (const name of [
      'title',
      'streak',
      'organizations',
      'mode',
      'language',
      'notifications',
    ]) {
      expect(hiddenOnPhone(screen.getByTestId(name))).toBe(false);
    }
  });
});
