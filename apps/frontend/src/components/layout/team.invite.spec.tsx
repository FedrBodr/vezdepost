// @vitest-environment jsdom
import React from 'react';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SWRConfig } from 'swr';

const context = vi.hoisted(() => ({
  fetch: vi.fn(),
  secured: true,
  query: '',
}));
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => context.fetch,
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({ isSecured: context.secured }),
}));
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => ({ email: 'me@example.test' }),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(context.query),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@gitroom/frontend/components/onboarding/onboarding.modal', () => ({
  OnboardingModal: () => <div>onboarding</div>,
}));
vi.mock(
  '@gitroom/react/translation/get.transation.service.client',
  async () => {
    const { default: ru } = await import(
      '@gitroom/react/translation/locales/ru/translation.json'
    );
    const t = (key: string, fallback: string, values: any = {}) =>
      ((ru as Record<string, string>)[key] || fallback).replace(
        /{{(\w+)}}/g,
        (_, name) => values[name]
      );
    return { useT: () => t };
  }
);

import { ModalManager, useModals } from './new-modal';
import { TeamInvite } from './team.invite';
import { Onboarding } from '@gitroom/frontend/components/onboarding/onboarding';

vi.stubGlobal('React', React);

const shown = {
  id: 'invite-1',
  state: 'open',
  organization: 'Кофейня',
  role: 'ADMIN',
  invitedBy: 'boss@example.test',
};
const reload = vi.fn();
let invites: unknown[] = [];
let answer: () => unknown = () => ({ state: 'joined', id: 'org-2' });
const calls = (method: string) =>
  context.fetch.mock.calls.filter(
    ([, options]) => (options?.method || 'GET') === method
  );

const CloseAll = () => {
  const { closeAll } = useModals();
  React.useEffect((): (() => void) => closeAll, []);
  return <button onClick={closeAll}>close everything</button>;
};
const open = async (
  invite: Record<string, unknown> | null = {},
  { phone, onboarding }: { phone?: boolean; onboarding?: boolean } = {}
) => {
  invites = [invite && { ...shown, ...invite }];
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ModalManager>
        <CloseAll />
        <TeamInvite phone={phone} />
        {onboarding && <Onboarding />}
      </ModalManager>
    </SWRConfig>
  );
  await waitFor(() => expect(calls('GET')).toHaveLength(1));
  return invite ? await screen.findByRole('dialog') : null;
};
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  context.secured = true;
  context.query = '';
  answer = () => ({ state: 'joined', id: 'org-2' });
  context.fetch.mockReset();
  context.fetch.mockImplementation(async (_url: string, options?: any) => ({
    ok: true,
    json: async () =>
      (options?.method || 'GET') === 'GET'
        ? { invite: invites.length > 1 ? invites.shift() : invites[0] }
        : options.method === 'POST'
        ? answer()
        : { declined: true },
  }));
  reload.mockReset();
  vi.stubGlobal('location', { ...window.location, reload });
});
afterEach(cleanup);

describe('the invite window', () => {
  it('is not there without an invite', async () => {
    await open(null);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says who invites, where, as whom and what it means', async () => {
    const dialog = await open();
    expect(dialog!.textContent).toContain('Приглашение в команду');
    expect(screen.getByText('Кофейня')).toBeTruthy();
    expect(screen.getByText('boss@example.test')).toBeTruthy();
    expect(screen.getByText('Администратор')).toBeTruthy();
    expect(dialog!.textContent).toContain(
      'администраторы смогут ими управлять'
    );
    expect(dialog!.textContent).toContain('увидят вашу почту');
    // nothing is chosen for the person
    expect(document.activeElement?.tagName).not.toBe('BUTTON');
    expect(calls('POST')).toEqual([]);
  });

  it('shows the name of the team as a text of one line', async () => {
    const name = `<b>${'Команда '.repeat(16)}</b>`;
    await open({ organization: name });
    const shownName = screen.getByTitle(name);
    expect(shownName.textContent).toBe(name);
    expect(shownName.querySelector('b')).toBeNull();
    expect(shownName.className).toContain('truncate');
  });

  it('leaves out the inviter of an older link', async () => {
    const dialog = await open({ invitedBy: null });
    expect(dialog!.textContent).not.toContain('Приглашает');
  });

  it('joins and opens the team', async () => {
    await open();
    press('Вступить');
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(calls('POST')).toEqual([
      [
        '/user/join-org',
        {
          method: 'POST',
          headers: {},
          body: JSON.stringify({ id: 'invite-1', keepCurrent: false }),
        },
      ],
    ]);
  });

  it('sends one answer', async () => {
    let finish: (value: unknown) => void = () => {};
    answer = () => new Promise((resolve) => (finish = resolve));
    await open();
    press('Вступить');
    press('Вступить');
    press('Отказаться');
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    finish({ state: 'joined', id: 'org-2' });
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(calls('DELETE')).toEqual([]);
  });

  it('on a phone says where the team opens and stays', async () => {
    const dialog = await open({}, { phone: true });
    expect(dialog!.textContent).toContain('версии для компьютера');
    press('Вступить');
    await screen.findByText(/Вы вступили в команду/);
    expect(JSON.parse(calls('POST')[0][1].body)).toEqual({
      id: 'invite-1',
      keepCurrent: true,
    });
    expect(reload).not.toHaveBeenCalled();
    press('Понятно');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('declines', async () => {
    await open();
    press('Отказаться');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('DELETE')[0][0]).toBe('/user/invite');
    expect(calls('POST')).toEqual([]);
  });

  it('answers nothing when it is closed', async () => {
    await open();
    press('Закрыть');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('POST')).toEqual([]);
    expect(calls('DELETE')).toEqual([]);
  });

  it('asks to come back with the address of the invite', async () => {
    const dialog = await open({ state: 'other_email' });
    expect(dialog!.textContent).toContain('отправлено на другой адрес');
    expect(dialog!.textContent).toContain('me@example.test');
    expect(screen.queryByRole('button', { name: 'Вступить' })).toBeNull();
    press('Отказаться');
    await waitFor(() => expect(calls('DELETE')).toHaveLength(1));
  });

  it('tells a member that there is nothing to answer', async () => {
    const dialog = await open({ state: 'member' });
    expect(dialog!.textContent).toContain('Вы уже в этой команде');
    expect(screen.queryByRole('button', { name: 'Вступить' })).toBeNull();
    press('Понятно');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each([
    [null, /больше не действует/],
    ['other_email', /отправлено на другой адрес/],
    ['member', /Вы уже в этой команде/],
  ])('answers what the server found out: %s', async (state, text) => {
    answer = () => ({ state, id: null });
    await open();
    press('Вступить');
    await screen.findByText(text);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Вступить' })).toBeNull();
  });

  it('shows the other invite when another link was opened meanwhile', async () => {
    answer = () => ({ state: 'changed', id: null });
    await open();
    invites = [{ ...shown, id: 'invite-2', organization: 'Пекарня' }];
    press('Вступить');
    await screen.findByText('Пекарня');
    await screen.findByText(/другое приглашение/);
    answer = () => ({ state: 'joined', id: 'org-3' });
    press('Вступить');
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(JSON.parse(calls('POST')[1][1].body).id).toBe('invite-2');
  });

  it.each([
    ['POST', 'Вступить'],
    ['DELETE', 'Отказаться'],
  ])('can be answered again after a failed %s', async (method, name) => {
    await open();
    context.fetch.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    press(name);
    await screen.findByText(/Попробуйте ещё раз/);
    press(name);
    await waitFor(() => expect(calls(method)).toHaveLength(2));
  });

  it('sends the invite itself where cookies do not reach the server', async () => {
    context.secured = false;
    document.cookie = 'org=token; path=/';
    await open();
    expect(calls('GET')[0][1]).toEqual({ headers: { org: 'token' } });
    press('Отказаться');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('DELETE')[0][1].headers).toEqual({ org: 'token' });
    expect(document.cookie).not.toContain('org=token');
  });

  it.each([
    ['closed without an answer', {}, true],
    ['the person is a member', { state: 'member' }, false],
    ['not valid', null, false],
  ] as const)(
    'keeps its copy in the page until an answer: %s',
    async (_name, invite, kept) => {
      context.secured = false;
      document.cookie = 'org=token; path=/';
      if (await open(invite)) {
        press('Закрыть');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      }
      await waitFor(() =>
        expect(document.cookie.includes('org=token')).toBe(kept)
      );
    }
  );
});

describe('onboarding', () => {
  beforeEach(() => {
    context.query = 'onboarding=true';
  });

  it('opens at once without an invite', async () => {
    await open(null, { onboarding: true });
    await screen.findByText('onboarding');
  });

  it('waits for the answer to an invite', async () => {
    await open({}, { onboarding: true });
    expect(screen.queryByText('onboarding')).toBeNull();
    press('Отказаться');
    await screen.findByText('onboarding');
    expect(screen.queryByText('Кофейня')).toBeNull();
  });

  it('opens when something else closed the invite', async () => {
    await open({}, { onboarding: true });
    press('close everything');
    await screen.findByText('onboarding');
    expect(calls('DELETE')).toEqual([]);
  });

  it('opens when the invite could not be read', async () => {
    context.fetch.mockImplementation(async () => ({ ok: false }));
    await open(null, { onboarding: true });
    await screen.findByText('onboarding');
  });
});
