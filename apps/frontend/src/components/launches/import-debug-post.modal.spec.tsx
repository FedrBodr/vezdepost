// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
const show = vi.hoisted(() => vi.fn());

vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetchMock,
}));
vi.mock('@gitroom/react/toaster/toaster', () => ({
  useToaster: () => ({ show }),
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock(
  '@gitroom/frontend/components/launches/helpers/use.integration.list',
  () => ({
    useIntegrationList: () => ({
      data: [{ id: 'slack-1', identifier: 'slack', name: 'Slack' }],
    }),
  })
);
vi.mock('@gitroom/react/form/button', () => ({
  Button: ({ children, loading, ...props }: any) => (
    <button {...props}>{children}</button>
  ),
}));

import { ImportDebugPostModal } from './import-debug-post.modal';

const importPost = async (saved: object) => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => [saved] });
  const close = vi.fn();
  render(<ImportDebugPostModal close={close} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: {
      value: JSON.stringify({
        posts: [{ value: [{ content: 'x', image: [], delay: 0 }] }],
        _debug: { providerIdentifier: 'slack', errors: [] },
      }),
    },
  });
  fireEvent.click(screen.getByText('Slack'));
  fireEvent.click(screen.getByText('Import as Draft'));
  await waitFor(() => expect(close).toHaveBeenCalled());
};

// the component relies on the automatic JSX runtime of the app
vi.stubGlobal('React', React);

describe('ImportDebugPostModal', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    show.mockClear();
  });

  it('warns about the pictures removed from the text', async () => {
    await importPost({ postId: 'post-1', removedImages: 1 });

    expect(show).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledWith(
      'Pictures from other sites were removed from the text. Upload them to the media library first',
      'warning'
    );
  });

  it('reports the import when nothing was removed', async () => {
    await importPost({ postId: 'post-1' });

    expect(show).toHaveBeenCalledWith(
      'Post imported as draft successfully',
      'success'
    );
  });
});
