// @vitest-environment jsdom
import React, { FC } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => vi.fn(),
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({
    storageProvider: 'local',
    backendUrl: 'https://backend.test',
    disableImageCompression: false,
    transloadit: [] as string[],
    mediaProcessing: false,
  }),
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@gitroom/react/toaster/toaster', () => ({
  useToaster: () => ({ show: vi.fn() }),
}));

import { CompressionWrapper, useUppyUploader } from './new.uploader';

const compressors = (disableCompression?: boolean) => {
  const found: unknown[] = [];
  const Uploader: FC = () => {
    const uppy = useUppyUploader({
      allowedFileTypes: 'image/*',
      onUploadSuccess: vi.fn(),
      onStart: vi.fn(),
      onEnd: vi.fn(),
      disableCompression,
    });
    uppy.iteratePlugins((plugin: unknown) => {
      if (plugin instanceof CompressionWrapper) {
        found.push(plugin);
      }
    });
    return null;
  };
  render(<Uploader />);
  return found.length;
};

describe('useUppyUploader compression', () => {
  afterEach(() => cleanup());

  it('shrinks pictures of a post', () => {
    expect(compressors()).toBe(1);
  });

  it('leaves the picture as it is when asked', () => {
    expect(compressors(true)).toBe(0);
  });
});
