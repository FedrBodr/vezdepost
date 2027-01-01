// @vitest-environment jsdom
import 'reflect-metadata';
import React, { FC, PropsWithChildren, ReactNode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FormProvider, useForm } from 'react-hook-form';

const state = vi.hoisted(() => ({
  config: undefined as any,
  modal: undefined as any,
  uploader: vi.fn(),
}));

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
vi.mock('@gitroom/frontend/components/layout/new-modal', () => ({
  useModals: () => ({
    openModal: (modal: unknown) => {
      state.modal = modal;
    },
    closeCurrent: vi.fn(),
  }),
}));
vi.mock('@gitroom/frontend/components/media/new.uploader', () => ({
  useUppyUploader: (props: unknown) => {
    state.uploader(props);
    return { on: vi.fn(), off: vi.fn(), addFiles: vi.fn(), addFile: vi.fn() };
  },
}));
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => async () => ({ json: async () => ({ results: [] as unknown[], pages: 0 }) }),
}));
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => ({}),
}));
vi.mock('@uppy/react', () => ({
  Dashboard: (): null => null,
  FileInput: (): null => null,
  ProgressBar: (): null => null,
}));
vi.mock(
  '@gitroom/frontend/components/new-launch/providers/medium/medium.tags',
  () => ({ MediumTags: (): null => null })
);
vi.mock(
  '@gitroom/frontend/components/new-launch/providers/youtube/youtube.preview',
  () => ({ YoutubePreview: (): null => null })
);

const Wrapper: FC<PropsWithChildren> = ({ children }) => {
  const form = useForm();
  return <FormProvider {...form}>{children}</FormProvider>;
};

const openLibrary = (element: ReactNode) => {
  render(<>{element}</>, { wrapper: Wrapper });
  fireEvent.click(screen.getByText('Select'));
  render(<>{state.modal.children(vi.fn())}</>, { wrapper: Wrapper });
};

describe('YouTube settings: cover', () => {
  beforeAll(async () => {
    vi.stubGlobal('React', React);
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    await import('./youtube.provider');
  });
  beforeEach(() => {
    state.uploader.mockClear();
  });
  afterEach(() => cleanup());

  it('uploads the cover as it is and says what fits', () => {
    const Settings = state.config.SettingsComponent;
    openLibrary(<Settings />);

    expect(state.uploader).toHaveBeenCalledWith(
      expect.objectContaining({
        allowedFileTypes: 'image/*',
        disableCompression: true,
      })
    );
    expect(screen.getByText('JPEG or PNG, 16:9, up to 10 MB')).not.toBeNull();
  });

  it('keeps shrinking pictures chosen in other places', async () => {
    const { MediaComponent } = await import(
      '@gitroom/frontend/components/media/media.component'
    );
    openLibrary(
      <MediaComponent
        label="Cover"
        description=""
        name="cover"
        type="image"
        onChange={vi.fn()}
      />
    );

    expect(state.uploader).toHaveBeenCalled();
    expect(state.uploader.mock.calls[0][0].disableCompression).toBeFalsy();
  });
});
