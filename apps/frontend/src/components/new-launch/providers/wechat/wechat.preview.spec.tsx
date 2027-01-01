// @vitest-environment jsdom

import React, { FC } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IntegrationContext } from '@gitroom/frontend/components/launches/helpers/use.integration';

vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@gitroom/react/helpers/use.media.directory', () => ({
  useMediaDirectory: () => ({ set: (path: string) => path }),
}));
vi.mock(
  '@gitroom/frontend/components/launches/general.preview.component',
  () => ({ GeneralPreviewComponent: () => <div>article text</div> })
);

import { WechatPreview } from './wechat.preview';

const Preview: FC<{ settings: object }> = ({ settings }) => (
  <FormProvider {...useForm({ defaultValues: settings })}>
    <IntegrationContext.Provider
      value={
        {
          value: [{ content: '', image: [{ id: '1', path: '/attached.png' }] }],
        } as any
      }
    >
      <WechatPreview />
    </IntegrationContext.Provider>
  </FormProvider>
);

describe('WechatPreview', () => {
  afterEach(cleanup);

  it('shows the cover, title, author and description above the text', () => {
    render(
      <Preview
        settings={{
          title: 'Заголовок',
          author: 'Автор',
          digest: 'Кратко',
          main_image: { id: '2', path: '/cover.png' },
        }}
      />
    );

    for (const text of ['Заголовок', 'Автор', 'Кратко', 'article text']) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.getByRole('img').getAttribute('src')).toBe('/cover.png');
  });

  it('takes the first attached picture when there is no cover', () => {
    render(<Preview settings={{}} />);
    expect(screen.getByRole('img').getAttribute('src')).toBe('/attached.png');
    expect(screen.getByText('Title')).toBeTruthy();
  });
});
