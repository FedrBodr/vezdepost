// @vitest-environment jsdom
import {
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
const toast = vi.hoisted(() => vi.fn());

vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetchMock,
}));
vi.mock('@gitroom/react/toaster/toaster', () => ({
  useToaster: () => ({ show: toast }),
}));
vi.mock('@gitroom/frontend/components/layout/new-modal', () => ({
  useDecisionModal: () => ({ open: vi.fn() }),
  useModals: () => ({ openModal: vi.fn() }),
}));
vi.mock('@gitroom/frontend/components/media/media.component', () => ({
  MediaBox: (): null => null,
  mediaLibrarySize: () => '100%',
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));

import { DeveloperComponent } from './developer.component';

const save = async (ok: boolean) => {
  fetchMock.mockImplementation(async (_url: string, options?: any) =>
    options?.method === 'PUT'
      ? { ok }
      : {
          ok: true,
          text: async () =>
            JSON.stringify({
              name: 'My tool',
              clientId: 'pca_1',
              redirectUrl: 'https://tool.example.com/callback',
            }),
        }
  );
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <DeveloperComponent />
    </SWRConfig>
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Edit App' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(toast).toHaveBeenCalled());
};

beforeEach(() => {
  cleanup();
  fetchMock.mockReset();
  toast.mockReset();
});

describe('changing an app', () => {
  it('says that the app was updated', async () => {
    await save(true);
    expect(toast.mock.calls).toEqual([['App updated', 'success']]);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('keeps the form open when the server refused', async () => {
    await save(false);
    expect(toast.mock.calls).toEqual([['Failed to update app', 'warning']]);
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  });
});

describe('creating an app', () => {
  const create = async (ok: boolean) => {
    fetchMock.mockImplementation(async (_url: string, options?: any) =>
      options?.method === 'POST'
        ? { ok, json: async () => (ok ? { clientSecret: 'pcs_1' } : {}) }
        : { ok: true, text: async () => 'false' }
    );
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <DeveloperComponent />
      </SWRConfig>
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create OAuth App' })
    );
    expect(screen.getByText(/^The full address with https:/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('My Application'), {
      target: { value: 'My tool' },
    });
    fireEvent.change(
      screen.getByPlaceholderText('https://yourapp.com/callback'),
      { target: { value: ' https://tool.example.com/callback ' } }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
  };

  it('closes the form after the app was created', async () => {
    await create(true);
    expect(toast.mock.calls[0][1]).toBe('success');
    const [, options] = fetchMock.mock.calls.find(
      ([, options]) => options?.method === 'POST'
    )!;
    expect(JSON.parse(options.body).redirectUrl).toBe(
      'https://tool.example.com/callback'
    );
    expect(screen.queryByRole('button', { name: 'Create' })).toBeNull();
  });

  it('keeps the form open when the server refused', async () => {
    await create(false);
    expect(toast.mock.calls).toEqual([['Failed to create app', 'warning']]);
    expect(screen.getByRole('button', { name: 'Create' })).toBeTruthy();
  });
});

describe('what an app can connect', () => {
  const read = (path: string) =>
    readFileSync(join(__dirname, '../../../../..', path), 'utf8');
  const locale = (language: string) =>
    JSON.parse(
      read(
        `libraries/react-shared-libraries/src/translation/locales/${language}/translation.json`
      )
    );
  const sources = [
    'apps/frontend/src/components/developer/developer.component.tsx',
    'apps/frontend/src/components/public-api/public.component.tsx',
  ].map(read);
  const keys = [
    'oauth_app_note_line1',
    'oauth_app_note_line2',
    'create_an_oauth_application',
    'api_auth_note_line1',
    'api_auth_note_line2',
    'api_auth_note_line3',
    'api_auth_note_line4',
    'oauth_app_redirect_hint',
  ];

  it('does not offer to connect other users', () => {
    for (const source of sources) {
      expect(source).not.toMatch(/other Vezdepost users|your users/i);
      expect(source).toContain(
        'Other organizations can be connected only by apps from our trusted list.'
      );
    }
  });

  it('is written in both languages', () => {
    const en = locale('en');
    const ru = locale('ru');
    for (const key of keys) {
      expect(sources.join(''), key).toContain(`'${en[key]}'`);
      expect(ru[key], key).toMatch(/[а-яё]/i);
    }
  });
});
