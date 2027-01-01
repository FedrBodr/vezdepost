// @vitest-environment jsdom
import 'reflect-metadata';
import React, { FC, PropsWithChildren } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FormProvider, useForm } from 'react-hook-form';

const state = vi.hoisted(() => ({ config: undefined as any }));

vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock(
  '@gitroom/frontend/components/new-launch/providers/high.order.provider',
  () => ({
    PostComment: { ALL: 0, POST: 1, COMMENT: 2 },
    withProvider: (config: unknown): null => {
      state.config = config;
      return null;
    },
  })
);
vi.mock('@gitroom/frontend/components/media/media.component', () => ({
  MediaComponent: (): null => null,
}));
vi.mock(
  '@gitroom/frontend/components/new-launch/providers/medium/medium.tags',
  () => ({ MediumTags: (): null => null })
);
vi.mock(
  '@gitroom/frontend/components/new-launch/providers/youtube/youtube.preview',
  () => ({ YoutubePreview: (): null => null })
);

const renderSettings = (stored: Record<string, unknown>) => {
  let form: any;
  const Wrapper: FC<PropsWithChildren> = ({ children }) => {
    // the same way high.order.provider.tsx builds it
    form = useForm(Object.keys(stored).length ? { values: stored } : {});
    return <FormProvider {...form}>{children}</FormProvider>;
  };
  const Settings = state.config.SettingsComponent;
  render(<Settings />, { wrapper: Wrapper });
  return {
    shown: (document.querySelector('select[name="type"]') as HTMLSelectElement)
      .value,
    sent: form.getValues().type,
  };
};

describe('YouTube settings: who can watch', () => {
  beforeAll(async () => {
    vi.stubGlobal('React', React);
    await import('./youtube.provider');
  });
  afterEach(() => cleanup());

  it('makes a new video private', () => {
    expect(renderSettings({})).toEqual({ shown: 'private', sent: 'private' });
  });

  it.each(['public', 'unlisted', 'private'])(
    'keeps %s of a saved post',
    (type) => {
      expect(renderSettings({ type })).toEqual({ shown: type, sent: type });
    }
  );
});
