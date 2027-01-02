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

const fetchMock = vi.hoisted(() => vi.fn());
const uploader = vi.hoisted(() => ({ upload: vi.fn(), resume: vi.fn() }));
const search = vi.hoisted(() => ({ params: new URLSearchParams() }));
const list = vi.hoisted(() => ({
  isLoading: false,
  data: [
    ['vk-1', 'Мой VK', 'vk'],
    ['tg-1', 'Канал', 'telegram'],
  ].map(([id, name, identifier]) => ({
    id,
    name,
    identifier,
    picture: '/p.jpg',
    disabled: false,
    refreshNeeded: false,
    inBetweenSteps: false,
  })),
}));

const user = vi.hoisted(() => ({ id: 'user-1', orgId: 'org-1' }));
const confirm = vi.hoisted(() => vi.fn());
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
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => user,
}));
vi.mock('@gitroom/react/helpers/delete.dialog', () => ({
  deleteDialog: confirm,
}));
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
  () => ({ useIntegrationList: () => list })
);
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetchMock,
}));
vi.mock('@gitroom/frontend/components/mobile/use.mobile.upload', () => ({
  useMobileUpload: () => uploader,
}));
vi.mock('@gitroom/frontend/components/mobile/use.mobile.goal', () => ({
  useMobileGoal: () => vi.fn(),
}));
// The rich editor has its own spec; a textarea reports what it would.
vi.mock('@gitroom/frontend/components/mobile/mobile.editor', () => ({
  MobileEditor: ({ html, onChange }: any) => (
    <textarea
      data-html={html}
      value={html.replace(/<[^>]+>/g, '')}
      onChange={(event) =>
        onChange({
          html: event.target.value ? `<p>${event.target.value}</p>` : '',
          text: event.target.value,
        })
      }
    />
  ),
  textToEditorHtml: (text: string) => (text ? `<p>${text}</p>` : ''),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => search.params,
}));

import { customFetch } from '@gitroom/helpers/utils/custom.fetch.func';
import { MobileComposerProvider } from './mobile.composer';
import { draftKey, saveDraft, StoredDraft } from './mobile.draft';
import { MobilePostScreen } from './mobile.post.screen';
import { encodeSharePayload } from './share.payload';

// Another tab of /m unmounts the screen; the provider lives in the layout.
const App = ({ tab = 'post' }: { tab?: string }) => (
  <MobileComposerProvider>
    {tab === 'post' ? <MobilePostScreen /> : <div>Другая вкладка</div>}
  </MobileComposerProvider>
);
const openApp = () => {
  const view = render(<App />);
  return { ...view, go: (tab: string) => view.rerender(<App tab={tab} />) };
};

const response = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body } as Response);
const deferred = <T,>() => {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};
const textbox = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const type = (value: string) =>
  fireEvent.change(textbox(), { target: { value } });
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
const pick = (...names: string[]) =>
  fireEvent.change(screen.getByLabelText('Добавить фото или видео'), {
    target: {
      files: names.map((name) => new File(['x'], name)),
    },
  });
const pressed = (name: string) =>
  screen.getByRole('button', { name }).getAttribute('aria-pressed');
const image = (path: string) => document.querySelector(`img[src="${path}"]`);
const KEY = draftKey('user-1', 'org-1');
const stored = (): StoredDraft | null =>
  JSON.parse(localStorage.getItem(KEY) || 'null');
const leaveDraft = (patch: Partial<StoredDraft> = {}) =>
  saveDraft(KEY, {
    v: 1,
    savedAt: Date.now(),
    text: 'Привет',
    html: '<p>Привет</p>',
    media: [],
    schedule: 'now',
    dateValue: '',
    processing: [],
    interrupted: 0,
    ...patch,
  });
const publishButton = () =>
  screen.getByRole('button', { name: 'Опубликовать' }) as HTMLButtonElement;
const share = (text: string, media: { id: string; path: string }[] = []) => {
  search.params = new URLSearchParams({
    shared: encodeSharePayload({ text, media }),
  });
};
const statusOf = (answers: Record<string, () => Promise<unknown>>) =>
  fetchMock.mockImplementation((url: string) => {
    const id = url.match(/^\/media\/(.+)\/status$/)?.[1];
    return id && answers[id]
      ? answers[id]()
      : Promise.resolve(response({}, 200));
  });
const quickPosts = () =>
  fetchMock.mock.calls.filter(([url]) => url === '/posts/quick');

beforeEach(() => {
  cleanup();
  localStorage.clear();
  fetchMock.mockReset();
  uploader.upload.mockReset();
  uploader.resume.mockReset();
  confirm.mockReset();
  search.params = new URLSearchParams();
  window.history.replaceState(null, '', '/m');
});

describe('the post while another tab of /m is open', () => {
  it('keeps text, media and date while another tab is open', async () => {
    uploader.upload.mockResolvedValueOnce({ id: 'm1', path: '/a.jpg' });
    const { go } = openApp();
    type('Привет');
    pick('a.jpg');
    await waitFor(() => expect(image('/a.jpg')).toBeTruthy());
    press('Дата');
    const date = () => screen.getByLabelText('Дата') as HTMLInputElement;
    fireEvent.change(date(), { target: { value: '2099-01-02T10:30' } });
    go('queue');
    go('post');
    expect(textbox().value).toBe('Привет');
    expect(image('/a.jpg')).toBeTruthy();
    expect(date().value).toBe('2099-01-02T10:30');
  });

  it('keeps uploading while another tab is open', async () => {
    const file = deferred<{ id: string; path: string }>();
    uploader.upload.mockReturnValueOnce(file.promise);
    const { go } = openApp();
    pick('a.jpg');
    await waitFor(() => expect(uploader.upload).toHaveBeenCalledTimes(1));
    go('queue');
    expect(uploader.upload.mock.calls[0][1].signal.aborted).toBe(false);
    await act(async () => file.resolve({ id: 'm1', path: '/a.jpg' }));
    go('post');
    expect(image('/a.jpg')).toBeTruthy();
  });

  it('handles the send response while another tab is open', async () => {
    const first = deferred<Response>();
    fetchMock.mockReturnValueOnce(first.promise);
    const { go } = openApp();
    type('Привет');
    press('Мой VK');
    press('Канал');
    press('Опубликовать');
    go('queue');
    await act(async () =>
      first.resolve(
        response({
          published: [{ id: 'vk-1', name: 'Мой VK' }],
          failed: [{ id: 'tg-1', name: 'Канал', error: 'нет прав' }],
        })
      )
    );
    expect(JSON.parse(localStorage.getItem('vz-mobile-channels')!)).toEqual([
      'tg-1',
    ]);
    go('post');
    expect(textbox().value).toBe('Привет');
    expect(pressed('Мой VK')).toBe('false');
    expect(pressed('Канал')).toBe('true');

    const second = deferred<Response>();
    fetchMock.mockReturnValueOnce(second.promise);
    press('Опубликовать');
    go('queue');
    await act(async () =>
      second.resolve(
        response({ published: [{ id: 'tg-1', name: 'Канал' }], failed: [] })
      )
    );
    go('post');
    expect(textbox().value).toBe('');
    expect(
      screen.getByText('Отправляем: Канал. Результат на вкладке «Посты»')
    ).toBeTruthy();
  });

  it('sends once', () => {
    fetchMock.mockReturnValue(new Promise(() => undefined));
    openApp();
    type('Привет');
    press('Мой VK');
    const publish = screen.getByRole('button', { name: 'Опубликовать' });
    // Both taps land before React has re-rendered the disabled button.
    act(() => {
      publish.click();
      publish.click();
    });
    expect(quickPosts()).toHaveLength(1);
  });

  it('removing a ready file never calls the server', async () => {
    uploader.upload.mockResolvedValueOnce({ id: 'm1', path: '/a.jpg' });
    openApp();
    pick('a.jpg');
    await waitFor(() => expect(image('/a.jpg')).toBeTruthy());
    press('Убрать');
    expect(image('/a.jpg')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the draft after a reload', () => {
  it('restores text, formatting, media and date after a reload', async () => {
    uploader.upload.mockResolvedValueOnce({ id: 'm1', path: '/a.jpg' });
    const { unmount } = openApp();
    type('Привет');
    pick('a.jpg');
    await waitFor(() => expect(image('/a.jpg')).toBeTruthy());
    press('Дата');
    fireEvent.change(screen.getByLabelText('Дата'), {
      target: { value: '2099-01-02T10:30' },
    });
    unmount();
    statusOf({
      m1: async () => response({ id: 'm1', path: '/a.jpg', status: 'ready' }),
    });
    openApp();
    expect(textbox().dataset.html).toBe('<p>Привет</p>');
    expect(image('/a.jpg')).toBeTruthy();
    expect((screen.getByLabelText('Дата') as HTMLInputElement).value).toBe(
      '2099-01-02T10:30'
    );
    press('Мой VK');
    await waitFor(() => expect(publishButton().disabled).toBe(false));
  });

  it('does not overwrite a stored draft before it is restored', () => {
    leaveDraft();
    const before = localStorage.getItem(KEY);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    openApp();
    expect(setItem.mock.calls.filter(([key]) => key === KEY).length).toBe(0);
    setItem.mockRestore();
    expect(localStorage.getItem(KEY)).toBe(before);
    expect(textbox().value).toBe('Привет');
  });

  it('saves 500 ms after a change', () => {
    vi.useFakeTimers();
    try {
      openApp();
      type('Привет');
      act(() => void vi.advanceTimersByTime(499));
      expect(stored()).toBeNull();
      act(() => void vi.advanceTimersByTime(1));
      expect(stored()?.text).toBe('Привет');
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves right away on pagehide', () => {
    openApp();
    type('Привет');
    expect(stored()).toBeNull();
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(stored()?.text).toBe('Привет');
  });

  it('keeps saving the text while a long upload moves its percent', async () => {
    vi.useFakeTimers();
    try {
      let onPhase: (phase: string, percent: number) => void = () => undefined;
      uploader.upload.mockImplementationOnce((_file, options) => {
        onPhase = options.onPhase;
        return new Promise(() => undefined);
      });
      openApp();
      pick('a.mp4');
      await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
      type('Привет');
      for (let percent = 1; percent <= 6; percent++) {
        act(() => {
          onPhase('sending', percent);
          vi.advanceTimersByTime(100);
        });
      }
      expect(stored()).toMatchObject({ text: 'Привет', interrupted: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps date mode but empties a past date', () => {
    localStorage.setItem('vz-mobile-channels', '["vk-1"]');
    leaveDraft({ schedule: 'date', dateValue: '2020-01-02T10:30' });
    openApp();
    expect(pressed('Дата')).toBe('true');
    expect((screen.getByLabelText('Дата') as HTMLInputElement).value).toBe('');
    expect(publishButton().disabled).toBe(true);
  });

  it('takes the media path from the server', async () => {
    localStorage.setItem('vz-mobile-channels', '["vk-1"]');
    leaveDraft({ media: [{ id: 'm1', path: '/somebody-else.jpg' }] });
    const status = deferred<Response>();
    statusOf({ m1: () => status.promise });
    openApp();
    expect(publishButton().disabled).toBe(true);
    await act(async () =>
      status.resolve(response({ id: 'm1', path: '/mine.jpg', status: 'ready' }))
    );
    expect(publishButton().disabled).toBe(false);
    press('Опубликовать');
    expect(JSON.parse(quickPosts()[0][1].body).media).toEqual([
      { id: 'm1', path: '/mine.jpg' },
    ]);
  });

  it('drops media deleted from the library', async () => {
    leaveDraft({
      media: [
        { id: 'gone', path: '/gone.jpg' },
        { id: 'offline', path: '/offline.jpg' },
      ],
    });
    statusOf({
      gone: async () => response({ message: 'Not found' }, 404),
      offline: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    openApp();
    await waitFor(() =>
      expect(screen.getByText('Файл удалён из медиатеки')).toBeTruthy()
    );
    expect(image('/gone.jpg')).toBeNull();
    expect(image('/offline.jpg')).toBeTruthy();
  });

  it('checks media once per page load', async () => {
    leaveDraft({ media: [{ id: 'm1', path: '/a.jpg' }] });
    statusOf({
      m1: async () => response({ id: 'm1', path: '/a.jpg', status: 'ready' }),
    });
    const { go } = openApp();
    await act(async () => undefined);
    go('queue');
    go('post');
    await act(async () => undefined);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('resumes a video that was being converted', async () => {
    const video = deferred<{ id: string; path: string }>();
    uploader.resume.mockReturnValue(video.promise);
    leaveDraft({ processing: ['m2'] });
    openApp();
    expect(uploader.resume).toHaveBeenCalledTimes(1);
    expect(uploader.resume.mock.calls[0][0]).toBe('m2');
    expect(screen.getByText('Обработка')).toBeTruthy();
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(stored()?.processing).toEqual(['m2']);
    await act(async () => video.resolve({ id: 'm2', path: '/b.mp4' }));
    expect(screen.getByText('🎬')).toBeTruthy();
  });

  it('tells about files that did not finish uploading', async () => {
    uploader.upload.mockReturnValue(new Promise(() => undefined));
    const { unmount } = openApp();
    pick('a.jpg');
    await waitFor(() => expect(uploader.upload).toHaveBeenCalled());
    unmount();
    openApp();
    expect(
      screen.getByText('Файл не успел загрузиться — добавьте его ещё раз')
    ).toBeTruthy();
    pick('a.jpg');
    expect(
      screen.queryByText('Файл не успел загрузиться — добавьте его ещё раз')
    ).toBeNull();
  });
});

describe('the draft and a send', () => {
  const MAYBE_SENT = 'Проверьте вкладку «Посты»: пост мог уйти';
  const CUT_OFF = `Прошлая отправка оборвалась. ${MAYBE_SENT}`;
  const startSend = (names = ['Мой VK']) => {
    const answer = deferred<Response>();
    fetchMock.mockReturnValueOnce(answer.promise);
    const view = openApp();
    type('Привет');
    names.forEach(press);
    press('Опубликовать');
    return { ...view, answer };
  };

  it('clears the stored draft when the response arrives on another tab', async () => {
    const { go, answer } = startSend();
    expect(stored()?.sending).toBe(true);
    go('queue');
    vi.useFakeTimers();
    try {
      // The clock stands still: nothing here waits for the 500 ms.
      await act(async () =>
        answer.resolve(
          response({ published: [{ id: 'vk-1', name: 'Мой VK' }], failed: [] })
        )
      );
      expect(stored()).toBeNull();
      act(() => void window.dispatchEvent(new Event('pagehide')));
      expect(stored()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the stored draft even when the whole app was left', async () => {
    const { unmount, answer } = startSend();
    unmount();
    await act(async () =>
      answer.resolve(
        response({ published: [{ id: 'vk-1', name: 'Мой VK' }], failed: [] })
      )
    );
    expect(stored()).toBeNull();
  });

  it('keeps the stored draft for the failed channels after a partial success', async () => {
    const { answer } = startSend(['Мой VK', 'Канал']);
    await act(async () =>
      answer.resolve(
        response({
          published: [{ id: 'vk-1', name: 'Мой VK' }],
          failed: [{ id: 'tg-1', name: 'Канал', error: 'нет прав' }],
        })
      )
    );
    expect(stored()?.text).toBe('Привет');
    expect(stored()?.sending).toBeFalsy();
    expect(localStorage.getItem('vz-mobile-channels')).toBe('["tg-1"]');
  });

  it('marks the draft before sending and unmarks it after a server error', async () => {
    for (const status of [400, 500]) {
      const { answer, unmount } = startSend();
      expect(stored()?.sending).toBe(true);
      await act(async () => answer.resolve(response({}, status)));
      expect(stored()?.text).toBe('Привет');
      expect(stored()?.sending).toBeFalsy();
      expect(screen.queryByText(MAYBE_SENT)).toBeNull();
      unmount();
      localStorage.clear();
    }
  });

  it('lets go of the send when the app shows a payment dialog instead', async () => {
    for (const status of [402, 406]) {
      const network = vi.fn(async () => response({}, status));
      vi.stubGlobal('fetch', network);
      // like layout.context: the dialog is open and nobody has answered it
      const request = customFetch({
        baseUrl: '',
        afterRequest: () => new Promise<boolean>(() => undefined),
      });
      fetchMock.mockImplementationOnce(request);
      const { unmount } = openApp();
      type('Привет');
      press('Мой VK');
      press('Опубликовать');
      await waitFor(() => expect(publishButton().disabled).toBe(false));
      expect(network).toHaveBeenCalledTimes(1);
      expect(stored()?.text).toBe('Привет');
      expect(stored()?.sending).toBeFalsy();
      expect(screen.queryByText(MAYBE_SENT)).toBeNull();
      unmount();
      localStorage.clear();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the mark when the outcome is unknown', async () => {
    for (const outcome of [502, 504, 'offline']) {
      const { answer, unmount } = startSend();
      await act(async () =>
        outcome === 'offline'
          ? answer.reject(new TypeError('Failed to fetch'))
          : answer.resolve(response({}, outcome as number))
      );
      expect(screen.getByText(MAYBE_SENT)).toBeTruthy();
      type('Привет ещё');
      unmount();
      expect(stored()).toMatchObject({ text: 'Привет ещё', sending: true });
      localStorage.clear();
    }
  });

  it('warns when the previous send was cut off', () => {
    leaveDraft({ sending: true });
    openApp();
    expect(screen.getByText(CUT_OFF)).toBeTruthy();
  });

  it('stops warning once the post is out', async () => {
    localStorage.setItem('vz-mobile-channels', '["vk-1"]');
    leaveDraft({ sending: true });
    fetchMock.mockResolvedValueOnce(
      response({ published: [{ id: 'vk-1', name: 'Мой VK' }], failed: [] })
    );
    openApp();
    await act(async () => press('Опубликовать'));
    expect(screen.queryByText(CUT_OFF)).toBeNull();
    type('Новый');
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(stored()?.sending).toBeFalsy();
  });
});

describe('sharing into the draft and clearing it', () => {
  const ADDED = 'Добавлено к черновику';

  it('appends shared text and files to the draft', async () => {
    leaveDraft({
      text: 'Моё',
      html: '<p>Моё</p>',
      media: [{ id: 'm1', path: '/a.jpg' }],
    });
    statusOf({});
    share('Из галереи', [{ id: 'm2', path: '/b.jpg' }]);
    openApp();
    expect(textbox().dataset.html).toBe('<p>Моё</p><p>Из галереи</p>');
    expect(
      [...document.querySelectorAll('img')]
        .map((img) => img.getAttribute('src'))
        .filter((src) => src !== '/p.jpg')
    ).toEqual(['/a.jpg', '/b.jpg']);
    expect(screen.getByText(ADDED)).toBeTruthy();
    await act(async () => undefined);
  });

  it('counts a video that is still converting as a draft', () => {
    uploader.resume.mockReturnValue(new Promise(() => undefined));
    leaveDraft({ text: '', html: '', processing: ['m2'] });
    share('Из галереи');
    openApp();
    expect(screen.getByText(ADDED)).toBeTruthy();
  });

  it('says nothing when there was no draft', () => {
    share('Из галереи');
    openApp();
    expect(textbox().value).toBe('Из галереи');
    expect(screen.queryByText(ADDED)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Начать заново' })).toBeNull();
  });

  it('start over keeps only the shared content', async () => {
    leaveDraft({
      text: 'Моё',
      html: '<p>Моё</p>',
      media: [{ id: 'm1', path: '/a.jpg' }],
      schedule: 'queue',
    });
    statusOf({});
    share('Из галереи', [{ id: 'm2', path: '/b.jpg' }]);
    openApp();
    confirm.mockResolvedValueOnce(false);
    await act(async () => press('Начать заново'));
    expect(textbox().dataset.html).toContain('Моё');
    confirm.mockResolvedValueOnce(true);
    await act(async () => press('Начать заново'));
    expect(textbox().dataset.html).toBe('<p>Из галереи</p>');
    expect(image('/a.jpg')).toBeNull();
    expect(image('/b.jpg')).toBeTruthy();
    expect(screen.queryByText(ADDED)).toBeNull();
    expect(pressed('Сейчас')).toBe('true');
    expect(fetchMock.mock.calls.some(([url]) => /cancel/.test(url))).toBe(
      false
    );
  });

  it('asks before clearing', async () => {
    leaveDraft();
    openApp();
    confirm.mockResolvedValueOnce(false);
    await act(async () => press('Очистить'));
    expect(textbox().value).toBe('Привет');
    confirm.mockResolvedValueOnce(true);
    await act(async () => press('Очистить'));
    expect(textbox().value).toBe('');
    expect(stored()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Очистить' })).toBeNull();
  });

  it('clearing cancels running uploads but not ready files', async () => {
    uploader.upload
      .mockResolvedValueOnce({ id: 'm1', path: '/a.jpg' })
      .mockReturnValueOnce(new Promise(() => undefined));
    openApp();
    pick('a.jpg', 'b.mov');
    await waitFor(() => expect(uploader.upload).toHaveBeenCalledTimes(2));
    confirm.mockResolvedValueOnce(true);
    await act(async () => press('Очистить'));
    // The uploader tells the server itself once its signal fires.
    expect(uploader.upload.mock.calls[1][1].signal.aborted).toBe(true);
    expect(image('/a.jpg')).toBeNull();
    expect(screen.queryByText('Ждёт')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
