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
import { join } from 'node:path';
import React from 'react';
import { SWRConfig } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
const query = vi.hoisted(() => ({ value: '' }));

vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetchMock,
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(query.value),
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@gitroom/frontend/components/new-layout/logo', () => ({
  Logo: (): null => null,
}));

import { OAuthAuthorize } from './authorize.component';

const ACCESS = '/oauth/authorize/access?client_id=pca_1';
const json = (body: any, ok = true) => ({ ok, json: async () => body });

let info: any;
let infoOk: boolean;
let access: () => any;
let answer: () => any;

const accessCalls = () =>
  fetchMock.mock.calls.filter(([url]) => url === ACCESS).length;

const show = (logged = true) =>
  render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        dedupingInterval: 0,
        focusThrottleInterval: 0,
        shouldRetryOnError: false,
      }}
    >
      <OAuthAuthorize logged={logged} />
    </SWRConfig>
  );

const app = (kind: string, host: string, more = {}) => ({
  app: {
    name: 'Claimed name',
    picture: { path: '/logo.png' },
    ...more,
  },
  kind,
  host,
});

const authorizeButton = () =>
  screen.getByRole('button', { name: 'Authorize' }) as HTMLButtonElement;

beforeEach(() => {
  cleanup();
  fetchMock.mockReset();
  query.value = 'client_id=pca_1&response_type=code';
  info = app('web', 'claude.ai');
  infoOk = true;
  access = () =>
    json({
      allowed: true,
      own: true,
      email: 'a@b.c',
      organizationId: 'org-1',
      organization: 'Org',
    });
  answer = () => json({ statusCode: 400, message: 'raw' }, false);
  fetchMock.mockImplementation(async (url: string, options?: any) => {
    if (url === ACCESS) return access();
    if (options?.method === 'POST') return answer();
    return json(info, infoOk);
  });
});

describe('where the access goes', () => {
  it('shows the website before the name the app gave itself', async () => {
    const { container } = show();
    await screen.findByText('claude.ai');
    const text = container.textContent!;
    expect(text.indexOf('Access will go to:')).toBeGreaterThan(-1);
    expect(text.indexOf('claude.ai')).toBeLessThan(
      text.indexOf('Claimed name')
    );
    expect(text).toContain('The app calls itself:');
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows an app on this device', async () => {
    info = app('device', '');
    const { container } = show();
    await screen.findByText('an app on this device');
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows an app of the organization with its picture and host', async () => {
    info = app('organization', 'chatgpt.com');
    const { container } = show();
    await screen.findByText("your organization's app");
    expect(screen.getByText('chatgpt.com')).toBeTruthy();
    expect(container.querySelector('img')).toBeTruthy();
  });

  it('opens without a host', async () => {
    info = app('organization', '');
    show();
    await screen.findByText("your organization's app");
  });

  it('shows a trusted app by its host', async () => {
    info = app('trusted', 'partner.example.com');
    access = () =>
      json({ allowed: true, own: false, email: 'a@b.c', organization: 'Org' });
    const { container } = show();
    await screen.findByText('partner.example.com');
    expect(screen.queryByText("your organization's app")).toBeNull();
    await waitFor(() => expect(container.querySelector('img')).toBeTruthy());
  });

  it('does not call an app own before sign-in', async () => {
    info = app('organization', 'chatgpt.com');
    const { container } = show(false);
    await screen.findByText('chatgpt.com');
    expect(screen.queryByText("your organization's app")).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign in to Vezdepost' }));
    expect(accessCalls()).toBe(0);
  });
});

describe('a request that can not be continued', () => {
  it.each([
    [
      { error: 'invalid_redirect_uri', error_description: 'raw' },
      'This app can not be connected: its address is not on our trusted list.',
    ],
    [{ error: 'something_else' }, 'Invalid OAuth request'],
    [{ statusCode: 400, message: 'Invalid client_id' }, 'Invalid client_id'],
  ])('explains the answer %j', async (body, text) => {
    info = body;
    infoOk = false;
    show();
    await screen.findByText('Authorization Error');
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('whose access is given', () => {
  it('shows the account, the organization and the reminder', async () => {
    show();
    await screen.findByText('a@b.c');
    expect(screen.getByText('Org')).toBeTruthy();
    expect(
      screen.getByText(
        'Allow only if you have just started connecting in this app yourself.'
      )
    ).toBeTruthy();
    expect(authorizeButton().disabled).toBe(false);
  });

  it('explains the refusal and offers no buttons', async () => {
    info = app('organization', 'example.com');
    access = () =>
      json({ allowed: false, own: false, email: 'a@b.c', organization: 'B' });
    const { container } = show();
    await screen.findByText(/created in another organization/);
    expect(screen.queryByRole('button', { name: 'Authorize' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByText("your organization's app")).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('keeps Authorize disabled until the check is done', async () => {
    let finish: (value: any) => void = () => undefined;
    access = () => new Promise((resolve) => (finish = resolve));
    show();
    await screen.findByText('claude.ai');
    expect(authorizeButton().disabled).toBe(true);
    await act(async () =>
      finish(
        json({ allowed: true, own: true, email: 'a@b.c', organization: 'Org' })
      )
    );
    await waitFor(() => expect(authorizeButton().disabled).toBe(false));
  });

  it.each([
    ['an error answer', () => json({ statusCode: 500 }, false)],
    ['a network error', () => Promise.reject(new Error('offline'))],
  ])('says so when the check ends with %s', async (_name, result) => {
    access = result;
    show();
    await screen.findByText('We could not check access. Reload the page.');
    expect(authorizeButton().disabled).toBe(true);
  });

  it('checks again when the person returns to the tab', async () => {
    show();
    await screen.findByText('Org');
    access = () =>
      json({ allowed: true, own: true, email: 'a@b.c', organization: 'New' });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByText('New');
  });
});

describe('answering', () => {
  it.each([
    ['a refusal', () => json({ statusCode: 400, message: 'raw' }, false)],
    ['a network error', () => Promise.reject(new Error('offline'))],
  ])('shows %s and lets the person try again', async (_name, result) => {
    answer = result;
    show();
    await screen.findByText('a@b.c');
    fireEvent.click(authorizeButton());
    await screen.findByText('Authorization failed. Start connecting again.');
    expect(authorizeButton().disabled).toBe(false);
  });

  it('sends the organization from the screen and shows a new one', async () => {
    const sent = () =>
      fetchMock.mock.calls
        .filter(([, options]) => options?.method === 'POST')
        .map(([, options]) => JSON.parse(options.body).organization_id);
    answer = () => json({ error: 'organization_changed' }, false);
    show();
    await screen.findByText('Org');
    access = () =>
      json({
        allowed: true,
        own: true,
        email: 'a@b.c',
        organizationId: 'org-2',
        organization: 'New',
      });
    fireEvent.click(authorizeButton());
    await screen.findByText(
      'The organization was switched while this screen was open. Check it and try again.'
    );
    await screen.findByText('New');
    expect(
      screen.queryByText('Authorization failed. Start connecting again.')
    ).toBeNull();
    fireEvent.click(authorizeButton());
    await waitFor(() => expect(sent()).toEqual(['org-1', 'org-2']));
  });

  it('only explains the refusal when the new organization does not fit', async () => {
    info = app('organization', 'example.com');
    answer = () => json({ error: 'organization_changed' }, false);
    show();
    await screen.findByText('Org');
    access = () =>
      json({
        allowed: false,
        own: false,
        email: 'a@b.c',
        organizationId: 'org-2',
        organization: 'New',
      });
    fireEvent.click(authorizeButton());
    await screen.findByText(/created in another organization/);
    // the answer is shown after the organization, give it a chance to appear
    await act(async () => undefined);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('does not approve again until the organization is known', async () => {
    show();
    await screen.findByText('Org');
    access = () => json({ statusCode: 500 }, false);
    fireEvent.click(authorizeButton());
    await screen.findByText('We could not check access. Reload the page.');
    expect(authorizeButton().disabled).toBe(true);
  });
});

describe('texts', () => {
  const locale = (language: string) =>
    JSON.parse(
      readFileSync(
        join(
          process.cwd(),
          `libraries/react-shared-libraries/src/translation/locales/${language}/translation.json`
        ),
        'utf8'
      )
    );

  it('has every key of the screen in English and Russian', () => {
    const source = readFileSync(
      join(
        process.cwd(),
        'apps/frontend/src/components/oauth/authorize.component.tsx'
      ),
      'utf8'
    );
    const keys = [...source.matchAll(/\bt\(\s*'(oauth_[a-z_]+)'/g)].map(
      ([, key]) => key
    );
    expect(keys.length).toBeGreaterThan(15);
    for (const key of keys) {
      expect(locale('en')[key], `en ${key}`).toBeTruthy();
      expect(locale('ru')[key], `ru ${key}`).toMatch(/[а-яё]/i);
    }
  });
});
