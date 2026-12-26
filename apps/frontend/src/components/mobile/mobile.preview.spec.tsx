// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));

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

  it('scrolls only the tab strip to the chosen tab', () => {
    render(
      <MobilePreview
        html={HTML}
        media={[]}
        channels={[channel('telegram'), channel('vk'), channel('max')]}
      />
    );
    const strip = screen.getByRole('tablist');
    const tab = screen.getByRole('tab', { name: 'Канал max' });
    const scrollIntoView = vi.fn();
    tab.scrollIntoView = scrollIntoView;
    Object.defineProperty(strip, 'clientWidth', { value: 360 });
    Object.defineProperty(tab, 'offsetLeft', { value: 400 });
    Object.defineProperty(tab, 'offsetWidth', { value: 120 });
    fireEvent.click(tab);
    expect(strip.scrollLeft).toBe(280);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(document.documentElement.scrollLeft).toBe(0);
    expect(document.body.scrollLeft).toBe(0);
  });

  it('does not leave the page on a link tap', () => {
    render(
      <MobilePreview html={HTML} media={[]} channels={[channel('max')]} />
    );
    // fireEvent returns false when the default action was prevented.
    expect(fireEvent.click(screen.getByText('сайт'))).toBe(false);
  });

  it('counts MAX markup and says when the post will not go out', () => {
    render(
      <MobilePreview
        html={`<p>${'а'.repeat(3_995)}<strong>б</strong></p>`}
        media={[]}
        channels={[channel('max')]}
      />
    );
    expect(
      screen.getByText(/слишком длинный текст, пост не выйдет/).textContent
    ).toMatch(/^4\s003 \/ 4\s000/);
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
