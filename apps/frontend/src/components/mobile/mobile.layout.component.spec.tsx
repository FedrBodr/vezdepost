// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { readFileSync } from 'node:fs';
import React from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import i18next from '@gitroom/react/translation/i18next';

vi.stubGlobal('React', React);
const nothing = vi.hoisted(() => () => null as null);
vi.mock('@gitroom/frontend/components/mobile/use.mobile.user', () => ({
  useMobileUser: () => ({
    data: { id: 'u', orgId: 'o', timezoneName: 'UTC' },
    mutate: vi.fn(),
  }),
}));
vi.mock('@gitroom/frontend/components/layout/use.personal.streak', () => ({
  useUserTimezoneSync: vi.fn(),
}));
vi.mock('@gitroom/frontend/components/layout/authenticated.app.opened', () => ({
  AuthenticatedAppOpened: nothing,
}));
vi.mock('@gitroom/frontend/components/layout/continue.provider', () => ({
  ContinueProvider: nothing,
}));
vi.mock('@gitroom/frontend/components/mobile/mobile.query.notice', () => ({
  MobileQueryNotice: nothing,
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/m' }));
vi.mock('@gitroom/frontend/components/mobile/mobile.composer', () => ({
  MobileComposerProvider: ({ children }: any) => children,
}));

import { MobileEditor } from './mobile.editor';
import { MobileLayoutComponent } from './mobile.layout.component';

beforeEach(async () => {
  cleanup();
  document.cookie = 'i18next-source=auto; Path=/';
  await act(async () => void (await i18next.changeLanguage('ru')));
});

it('changes the language of /m and marks it as chosen', async () => {
  render(
    <MobileLayoutComponent>
      <textarea defaultValue="черновик" />
      <MobileEditor html="" onChange={vi.fn()} />
    </MobileLayoutComponent>
  );
  const screenBefore = screen.getByDisplayValue('черновик');
  await waitFor(() =>
    expect(document.querySelector('[data-placeholder="Текст поста"]')).toBeTruthy()
  );
  fireEvent.click(screen.getByRole('button', { name: 'Сменить язык' }));
  await screen.findByRole('dialog', { name: 'Сменить язык' });
  fireEvent.click(document.querySelector('button[data-language="en"]')!);
  await waitFor(() => expect(screen.getByText('Full version')).toBeTruthy());
  expect(document.cookie).toContain('i18next=en');
  expect(document.cookie).toContain('i18next-source=chosen');
  // not mounted anew: what is being written stays
  expect(screen.getByDisplayValue('черновик')).toBe(screenBefore);
  await waitFor(() =>
    expect(document.querySelector('[data-placeholder="Post text"]')).toBeTruthy()
  );
});

it('asks browsers not to translate /m', () => {
  render(<MobileLayoutComponent>пост</MobileLayoutComponent>);
  expect(screen.getByText('пост').closest('[translate="no"]')).toBeTruthy();
  expect(
    readFileSync('apps/frontend/src/app/(app)/(mobile)/m/layout.tsx', 'utf8')
  ).toContain("google: 'notranslate'");
});
