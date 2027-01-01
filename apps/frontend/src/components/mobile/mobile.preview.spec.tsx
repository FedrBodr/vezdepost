// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock(
  '@gitroom/react/translation/get.transation.service.client',
  async () => {
    const { default: ru } = await import(
      '@gitroom/react/translation/locales/ru/translation.json'
    );
    const t = (
      key: string,
      fallback: string,
      values: Record<string, unknown> = {}
    ) =>
      ((ru as Record<string, string>)[key] || fallback).replace(
        /{{(\w+)}}/g,
        (_match, name) => String(values[name])
      );
    return { useT: () => t };
  }
);

import { MobilePreview } from './mobile.preview';
import { quickPostPreview } from './quick.post.preview';

const channel = (identifier: string) => ({
  id: identifier,
  name: `Канал ${identifier}`,
  identifier,
});
const HTML =
  '<p>Привет, <strong>мир</strong> и <em>курсив</em></p>' +
  '<p><a href="https://vezdepost.ru">сайт</a></p>';

beforeEach(cleanup);

describe('MobilePreview', () => {
  it('asks to choose a channel first', () => {
    render(<MobilePreview html={HTML} media={[]} channels={[]} />);
    expect(
      screen.getByText('Выберите канал ниже, чтобы увидеть пост.')
    ).toBeTruthy();
  });

  it('switches between the selected channels', () => {
    render(
      <MobilePreview
        html={HTML}
        media={[]}
        channels={[channel('telegram'), channel('vk')]}
      />
    );
    expect(screen.getByTestId('preview-text').querySelector('b')).toBeTruthy();
    expect(screen.queryByText(/не поддержива/)).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Канал vk' }));
    expect(screen.getByTestId('preview-text').textContent).toBe(
      'Привет, мир и курсив\n\nсайт — https://vezdepost.ru'
    );
    expect(
      screen.getByText(
        'Жирный и курсив здесь не поддерживаются: выйдет обычный текст.'
      )
    ).toBeTruthy();
    expect(screen.getByText('Ссылка выйдет так: текст — адрес.')).toBeTruthy();
  });

  it('wraps the tabs instead of scrolling them sideways', () => {
    render(
      <MobilePreview
        html={HTML}
        media={[]}
        channels={[channel('telegram'), channel('vk'), channel('max')]}
      />
    );
    const tabs = screen.getByRole('tablist');
    expect(tabs.className).toContain('flex-wrap');
    expect(tabs.className).not.toContain('overflow-x');
  });

  it('never gets lower than the editor or its own tallest tab', () => {
    let height = 172;
    const offsetHeight = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockImplementation(() => height);
    const view = (ids: string[]) => (
      <MobilePreview
        html={HTML}
        media={[]}
        channels={ids.map(channel)}
        minHeight={172}
      />
    );
    try {
      const { container, rerender } = render(view(['telegram', 'vk']));
      const root = container.firstElementChild as HTMLElement;
      expect(root.style.minHeight).toBe('172px');
      height = 300;
      fireEvent.click(screen.getByRole('tab', { name: 'Канал vk' }));
      height = 200;
      fireEvent.click(screen.getByRole('tab', { name: 'Канал telegram' }));
      expect(root.style.minHeight).toBe('300px');
      // The last channel switched off below the preview: still no jump.
      rerender(view([]));
      expect(
        (container.firstElementChild as HTMLElement).style.minHeight
      ).toBe('300px');
    } finally {
      offsetHeight.mockRestore();
    }
  });

  it('does not leave the page on a link tap', () => {
    render(
      <MobilePreview html={HTML} media={[]} channels={[channel('max')]} />
    );
    // fireEvent returns false when the default action was prevented.
    expect(fireEvent.click(screen.getByText('сайт'))).toBe(false);
  });

  it('shows the messages a long MAX post goes out as', () => {
    render(
      <MobilePreview
        html={`<p>${'а'.repeat(3_995)}<strong>б</strong></p>`}
        media={[]}
        channels={[channel('max')]}
      />
    );
    expect(screen.getByRole('status').textContent).toContain(
      'уйдёт 2 сообщениями'
    );
    expect(
      screen
        .getAllByTestId('preview-text')
        .map(({ textContent }) => textContent)
    ).toEqual(['а'.repeat(3_995), 'б']);
    expect(screen.queryByText(/пост не выйдет/)).toBeNull();
    expect(screen.getByText(/^4\s003 \/ 4\s000$/)).toBeTruthy();
  });

  it('says when a MAX post will not go out', () => {
    render(
      <MobilePreview
        html={`<p><a href="https://example.com/${'a'.repeat(4_000)}">x</a></p>`}
        media={[]}
        channels={[channel('max')]}
      />
    );
    expect(
      screen.getByText(/слишком длинный текст, пост не выйдет/)
    ).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('quickPostPreview notes', () => {
  const video = [{ id: 'v', path: 'https://media.test/clip.mp4' }];
  const image = [{ id: 'i', path: 'https://media.test/photo.jpg' }];

  it('says Latin bold becomes symbols in VK', () => {
    expect(
      quickPostPreview(channel('vk'), {
        html: '<p><strong>Sale 50</strong></p>',
        media: [],
      }).notes
    ).toEqual(['bold-symbols']);
  });

  it('says when list numbers and bullets are lost', () => {
    const html = '<ul><li><p>a</p></li></ul><ol><li><p>b</p></li></ol>';
    expect(quickPostPreview(channel('max'), { html, media: [] }).notes).toEqual(
      ['list-dashes', 'numbers-lost']
    );
    expect(
      quickPostPreview(channel('telegram'), { html, media: image }).notes
    ).toEqual([]);
    expect(
      quickPostPreview(channel('telegram'), { html, media: video }).notes
    ).toEqual(['list-dashes', 'numbers-lost']);
  });

  it('announces a separate text only when Telegram really splits', () => {
    const html = `<p>${'а'.repeat(1_100)}</p>`;
    expect(
      quickPostPreview(channel('telegram'), { html, media: video }).notes
    ).toEqual(['text-after-media']);
    expect(
      quickPostPreview(channel('telegram'), { html, media: image }).notes
    ).toEqual([]);
  });
});
