// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const list = vi.hoisted(() => ({ data: [] as any[], isLoading: false }));
const fetchMock = vi.hoisted(() => vi.fn());
const uploader = vi.hoisted(() => ({ upload: vi.fn(), resume: vi.fn() }));
const { upload } = uploader;
const goal = vi.hoisted(() => vi.fn());
const search = vi.hoisted(() => ({ params: new URLSearchParams() }));

vi.mock('@gitroom/react/translation/i18next', async () => {
  const { default: ru } = await import(
    '@gitroom/react/translation/locales/ru/translation.json'
  );
  return {
    default: {
      t: (key: string, fallback: string) =>
        (ru as Record<string, string>)[key] || fallback,
    },
  };
});
vi.mock(
  '@gitroom/react/translation/get.transation.service.client',
  async () => {
    const { default: ru } = await import(
      '@gitroom/react/translation/locales/ru/translation.json'
    );
    const t = (
      key: string,
      fallback: string,
      values: Record<string, string> = {}
    ) =>
      ((ru as Record<string, string>)[key] || fallback).replace(
        /{{(\w+)}}/g,
        (_, name) => values[name]
      );
    return { useT: () => t };
  }
);
vi.mock(
  '@gitroom/frontend/components/launches/helpers/use.integration.list',
  () => ({
    useIntegrationList: () => list,
  })
);
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetchMock,
}));
// Nobody signed in: nothing is kept between the tests. The draft has its own
// tests in mobile.composer.spec.tsx.
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: (): undefined => undefined,
}));
vi.mock('@gitroom/react/helpers/delete.dialog', () => ({
  deleteDialog: vi.fn(),
}));
vi.mock('@gitroom/frontend/components/mobile/use.mobile.upload', () => ({
  useMobileUpload: () => uploader,
}));
vi.mock('@gitroom/frontend/components/mobile/use.mobile.goal', () => ({
  useMobileGoal: () => goal,
}));
// The rich editor has its own spec; here a textarea stands in for it and
// reports what the editor would: one paragraph of HTML plus its plain text.
vi.mock('@gitroom/frontend/components/mobile/mobile.editor', () => ({
  MobileEditor: ({ html, onChange, onLinkSheet }: any) => (
    <>
      <textarea
        value={html.replace(/<[^>]+>/g, '')}
        onChange={(event) =>
          onChange({
            html: event.target.value ? `<p>${event.target.value}</p>` : '',
            text: event.target.value,
          })
        }
      />
      <button onClick={() => onLinkSheet(true)}>открыть ссылку</button>
      <button onClick={() => onLinkSheet(false)}>закрыть ссылку</button>
    </>
  ),
  textToEditorHtml: (text: string) => (text ? `<p>${text}</p>` : ''),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => search.params,
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { MobileComposerProvider } from './mobile.composer';
import { MobilePostScreen } from './mobile.post.screen';
import { encodeSharePayload } from './share.payload';

const renderScreen = () =>
  render(
    <MobileComposerProvider>
      <MobilePostScreen />
    </MobileComposerProvider>
  );

const channel = (overrides: Record<string, unknown>) => ({
  id: 'vk-1',
  name: 'Мой VK',
  identifier: 'vk',
  picture: '/vk.jpg',
  disabled: false,
  refreshNeeded: false,
  inBetweenSteps: false,
  ...overrides,
});

const okResponse = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body } as Response);

beforeEach(() => {
  cleanup();
  localStorage.clear();
  list.data = [
    channel({}),
    channel({ id: 'tg-1', name: 'Канал', identifier: 'telegram' }),
  ];
  list.isLoading = false;
  fetchMock.mockReset();
  upload.mockReset();
  goal.mockReset();
  search.params = new URLSearchParams();
  window.history.replaceState(null, '', '/m');
});

describe('MobilePostScreen', () => {
  it('asks a new user to connect the first channel', () => {
    list.data = [];
    renderScreen();
    expect(
      screen
        .getByRole('link', { name: 'Подключить первый канал' })
        .getAttribute('href')
    ).toBe('/m/channels');
  });

  it('does not show the first-run call to action while channels load', () => {
    list.isLoading = true;
    renderScreen();
    expect(
      screen.queryByRole('link', { name: 'Подключить первый канал' })
    ).toBeNull();
  });

  it('disables publish until the post is valid', () => {
    renderScreen();
    const publish = screen.getByRole('button', {
      name: 'Опубликовать',
    }) as HTMLButtonElement;
    expect(publish.disabled).toBe(true);
    expect(screen.getByText('Добавьте текст или фото')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Привет' },
    });
    expect(screen.getByText('Выберите хотя бы один канал')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Мой VK' }));
    expect(publish.disabled).toBe(false);
  });

  it('shows the preview of the selected channels and keeps the text', () => {
    renderScreen();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Привет' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Как будет' }));
    expect(
      screen.getByText('Выберите канал ниже, чтобы увидеть пост.')
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Мой VK' }));
    expect(screen.getByRole('tab', { name: 'Мой VK' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Канал' })).toBeNull();
    expect(screen.getByTestId('preview-text').textContent).toBe('Привет');
    fireEvent.click(screen.getByRole('button', { name: 'Текст' }));
    expect(screen.queryByTestId('preview-text')).toBeNull();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      'Привет'
    );
  });

  it('preview keeps the editor height', () => {
    const offsetHeight = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(172);
    try {
      renderScreen();
      fireEvent.click(screen.getByRole('button', { name: 'Как будет' }));
      expect(
        (
          screen.getByText('Выберите канал ниже, чтобы увидеть пост.')
            .parentElement as HTMLElement
        ).style.minHeight
      ).toBe('172px');
    } finally {
      offsetHeight.mockRestore();
    }
  });

  it('sends the draft to /posts/quick and reports success', async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({ published: [{ id: 'vk-1', name: 'Мой VK' }], failed: [] })
    );
    renderScreen();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Привет' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Мой VK' }));
    fireEvent.click(screen.getByRole('button', { name: 'В очередь' }));
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }));

    await waitFor(() =>
      expect(
        screen.getByText(
          'Поставлено в очередь: Мой VK. Время на вкладке «Посты»'
        )
      ).toBeTruthy()
    );
    expect(fetchMock).toHaveBeenCalledWith('/posts/quick', {
      method: 'POST',
      body: JSON.stringify({
        text: 'Привет',
        html: '<p>Привет</p>',
        media: [],
        integrationIds: ['vk-1'],
        schedule: { type: 'queue' },
      }),
      alwaysAnswer: true,
    });
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
    expect(goal).toHaveBeenCalledWith('mobile_quick_post_sent');
  });

  it('says when a post for a date goes out', async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({ published: [{ id: 'vk-1', name: 'Мой VK' }], failed: [] })
    );
    renderScreen();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Привет' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Мой VK' }));
    fireEvent.click(screen.getByRole('button', { name: 'Дата' }));
    fireEvent.change(screen.getByLabelText('Дата'), {
      target: { value: '2099-01-05T18:30' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }));
    await waitFor(() =>
      expect(
        screen.getByText('Запланировано на 05.01 18:30: Мой VK')
      ).toBeTruthy()
    );
  });

  it('does not send while an address of a link is being typed', () => {
    renderScreen();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Привет' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Мой VK' }));
    const publish = screen.getByRole('button', {
      name: 'Опубликовать',
    }) as HTMLButtonElement;
    fireEvent.click(screen.getByText('открыть ссылку'));
    expect(publish.disabled).toBe(true);
    expect(
      screen.getByText('Сначала нажмите «Готово» у ссылки')
    ).toBeTruthy();
    fireEvent.click(screen.getByText('закрыть ссылку'));
    expect(publish.disabled).toBe(false);
  });

  it('keeps the publish button above the keyboard', () => {
    const viewport = Object.assign(new EventTarget(), {
      height: window.innerHeight,
      offsetTop: 0,
    });
    vi.stubGlobal('visualViewport', viewport);
    try {
      renderScreen();
      const bar = screen.getByTestId('publish-bar');
      expect(bar.className).toContain('sticky');
      act(() => {
        viewport.height = window.innerHeight - 300;
        viewport.dispatchEvent(new Event('resize'));
      });
      expect(bar.className).toContain('fixed');
      expect(bar.className).not.toContain('sticky');
      expect(bar.style.bottom).toBe('300px');
      // otherwise the keyboard closes and the button leaves the finger
      expect(
        fireEvent.pointerDown(
          screen.getByRole('button', { name: 'Опубликовать' })
        )
      ).toBe(false);
      act(() => {
        viewport.height = window.innerHeight;
        viewport.dispatchEvent(new Event('resize'));
      });
      expect(bar.className).toContain('sticky');
      expect(bar.style.bottom).toBe('');
    } finally {
      vi.stubGlobal('visualViewport', undefined);
    }
  });

  it('keeps failed channels on screen and clears only on full success', async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({
        published: [{ id: 'vk-1', name: 'Мой VK' }],
        failed: [{ id: 'tg-1', name: 'Канал', error: 'слишком длинный текст' }],
      })
    );
    renderScreen();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Привет' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Мой VK' }));
    fireEvent.click(screen.getByRole('button', { name: 'Канал' }));
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }));

    await waitFor(() =>
      expect(screen.getByText('⚠️ Канал: слишком длинный текст')).toBeTruthy()
    );
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      'Привет'
    );
    expect(goal).toHaveBeenCalledWith('mobile_quick_post_sent');
  });

  it('keeps only the failed channels selected for a retry', async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({
        published: [{ id: 'vk-1', name: 'Мой VK' }],
        failed: [{ id: 'tg-1', name: 'Канал', error: 'слишком длинный текст' }],
      })
    );
    renderScreen();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Привет' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Мой VK' }));
    fireEvent.click(screen.getByRole('button', { name: 'Канал' }));
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }));

    await waitFor(() =>
      expect(screen.getByText('⚠️ Канал: слишком длинный текст')).toBeTruthy()
    );
    expect(
      screen
        .getByRole('button', { name: 'Мой VK' })
        .getAttribute('aria-pressed')
    ).toBe('false');
    expect(
      screen.getByRole('button', { name: 'Канал' }).getAttribute('aria-pressed')
    ).toBe('true');
  });

  it('explains when shared files could not be received or uploaded', () => {
    search.params = new URLSearchParams({ share_error: '1' });
    renderScreen();
    expect(
      screen.getByText(
        'Не удалось принять файлы — попробуйте добавить их кнопкой «+»'
      )
    ).toBeTruthy();
    cleanup();
    search.params = new URLSearchParams({
      shared: encodeSharePayload({ text: 'x', media: [], failed: 2 }),
    });
    renderScreen();
    expect(screen.getByText('Не загрузились файлы: 2')).toBeTruthy();
  });

  it('shows the server message on 400', async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({ message: 'Дата публикации уже прошла' }, 400)
    );
    renderScreen();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Привет' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Мой VK' }));
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }));
    await waitFor(() =>
      expect(screen.getByText('Дата публикации уже прошла')).toBeTruthy()
    );
  });

  it('prefills from a shared payload', () => {
    search.params = new URLSearchParams({
      shared: encodeSharePayload({
        text: 'Из галереи',
        media: [{ id: 'm1', path: '/a.jpg' }],
      }),
    });
    renderScreen();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      'Из галереи'
    );
    expect(document.querySelector('img[src="/a.jpg"]')).toBeTruthy();
  });

  it('uploads a picked file and shows the upload error inline', async () => {
    upload.mockRejectedValueOnce(new Error('Фото больше 10 МБ'));
    renderScreen();
    const input = screen.getByLabelText(
      'Добавить фото или видео'
    ) as HTMLInputElement;
    const file = new File(['x'], 'big.jpg', { type: 'image/jpeg' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() =>
      expect(screen.getByText('Фото больше 10 МБ')).toBeTruthy()
    );
    expect(screen.queryByText(/big\.jpg/)).toBeNull();
  });

  it('says that a video is being processed until it is ready', async () => {
    let finish: (media: { id: string; path: string }) => void = () => {};
    upload.mockImplementationOnce((_file, { onPhase, onProcessing }) => {
      onPhase('processing', 100);
      onProcessing('m1');
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    renderScreen();
    fireEvent.change(screen.getByLabelText('Добавить фото или видео'), {
      target: {
        files: [new File(['v'], 'a.mov', { type: 'video/quicktime' })],
      },
    });
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(
        'Видео обрабатывается'
      )
    );
    finish({ id: 'm1', path: '/u/a.mp4' });
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.getByText('🎬')).toBeTruthy();
  });

  it('cancels a video that is being converted', async () => {
    let signal: AbortSignal | undefined;
    upload.mockImplementationOnce(
      (_file: File, { onPhase, onProcessing, signal: given }: any) => {
        signal = given;
        onPhase('processing', 100);
        onProcessing('m1');
        return new Promise((resolve) =>
          given.addEventListener('abort', () => resolve(null))
        );
      }
    );
    renderScreen();
    fireEvent.change(screen.getByLabelText('Добавить фото или видео'), {
      target: { files: [new File(['v'], 'clip.mov')] },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Отменить' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByText('🎬')).toBeNull();
    expect(screen.queryByText(/clip\.mov/)).toBeNull();
  });

  it('keeps the button off and says why while a file is on its way', async () => {
    let finish: (media: { id: string; path: string }) => void = () => {};
    upload.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    renderScreen();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Привет' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Мой VK' }));
    fireEvent.change(screen.getByLabelText('Добавить фото или видео'), {
      target: { files: [new File(['x'], '1000000135.jpg')] },
    });
    const publish = screen.getByRole('button', {
      name: 'Опубликовать',
    }) as HTMLButtonElement;
    expect(publish.disabled).toBe(true);
    expect(screen.getByText('Дождитесь загрузки файлов')).toBeTruthy();
    finish({ id: 'm1', path: '/a.jpg' });
    await waitFor(() => expect(publish.disabled).toBe(false));
    expect(screen.queryByText('Дождитесь загрузки файлов')).toBeNull();
  });

  it('hints what the empty date field is for', () => {
    renderScreen();
    fireEvent.click(screen.getByRole('button', { name: 'Дата' }));
    const field = screen.getByLabelText('Дата') as HTMLInputElement;
    expect(field.className).toContain('w-full');
    expect(screen.getByText('Выберите дату и время')).toBeTruthy();
    fireEvent.change(field, { target: { value: '2099-01-02T10:30' } });
    expect(screen.queryByText('Выберите дату и время')).toBeNull();
  });

  it('keeps the publish button and its reason in view', () => {
    renderScreen();
    const publish = screen.getByRole('button', { name: 'Опубликовать' });
    const reason = screen.getByText('Добавьте текст или фото');
    expect(
      reason.compareDocumentPosition(publish) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    const bar = screen.getByTestId('publish-bar');
    expect(bar.contains(publish)).toBe(true);
    expect(bar.contains(reason)).toBe(true);
    expect(bar.className).toContain('sticky');
    expect(bar.className).toContain(
      'bottom-[calc(56px+env(safe-area-inset-bottom))]'
    );
  });

  it('remembers selected channels between visits', () => {
    localStorage.setItem(
      'vz-mobile-channels',
      JSON.stringify(['tg-1', 'gone'])
    );
    renderScreen();
    expect(
      screen.getByRole('button', { name: 'Канал' }).getAttribute('aria-pressed')
    ).toBe('true');
    expect(
      screen
        .getByRole('button', { name: 'Мой VK' })
        .getAttribute('aria-pressed')
    ).toBe('false');
  });

  it('selects the only channel so the channel hint never shows', () => {
    list.data = [
      channel({}),
      channel({ id: 'off-1', name: 'Выключен', disabled: true }),
    ];
    renderScreen();
    expect(
      screen
        .getByRole('button', { name: 'Мой VK' })
        .getAttribute('aria-pressed')
    ).toBe('true');
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Привет' },
    });
    expect(screen.queryByText('Выберите хотя бы один канал')).toBeNull();
    expect(
      (
        screen.getByRole('button', {
          name: 'Опубликовать',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false);
  });

  it('does not preselect anything when there are several channels', () => {
    renderScreen();
    expect(
      screen
        .getByRole('button', { name: 'Мой VK' })
        .getAttribute('aria-pressed')
    ).toBe('false');
  });
});
