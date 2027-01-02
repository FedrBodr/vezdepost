// @vitest-environment jsdom
import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Text from '@tiptap/extension-text';
import Paragraph from '@tiptap/extension-paragraph';
import HardBreak from '@tiptap/extension-hard-break';
import { History } from '@tiptap/extension-history';
import { resolvePlatformCapabilityV2 } from '@gitroom/helpers/utils/platform.capability.resolver';
import {
  PlainTextPasteExtension,
  plainTextToParagraphs,
} from '@gitroom/frontend/components/new-launch/plain-text-paste.extension';
import { createCanonicalEditorExtensions } from '@gitroom/frontend/components/new-launch/platform.editor.extensions';

vi.stubGlobal('React', React);
vi.mock(
  '@gitroom/react/translation/get.transation.service.client',
  async () => {
    const { default: ru } = await import(
      '@gitroom/react/translation/locales/ru/translation.json'
    );
    const t = (key: string, fallback: string) =>
      (ru as Record<string, string>)[key] || fallback;
    return { useT: () => t };
  }
);

import {
  createMobileEditorExtensions,
  editorValue,
  MobileEditor,
  textToEditorHtml,
} from './mobile.editor';

afterEach(cleanup);

// The desktop editor's composition (new-launch/editor.tsx) for a Telegram
// channel, where every button of the phone panel is native.
const desktopEditor = (content = '') => {
  const capability = resolvePlatformCapabilityV2({
    identifier: 'telegram',
    settings: {},
    media: [],
  }).fields[0];
  return new Editor({
    extensions: [
      Document,
      Paragraph,
      Text,
      HardBreak,
      PlainTextPasteExtension.configure({ applyPasteRules: true }),
      ...createCanonicalEditorExtensions(capability),
      History.configure({ depth: 100, newGroupDelay: 100 }),
    ],
    content,
  });
};
const mobileEditor = (content = '') =>
  new Editor({ extensions: createMobileEditorExtensions(), content });

// One "input" a person makes with the five buttons, run on any editor.
const typeFormattedPost = (editor: Editor) => {
  editor.commands.insertContent('Bold italic link');
  editor.commands.setTextSelection({ from: 1, to: 5 });
  editor.commands.toggleBold();
  editor.commands.setTextSelection({ from: 6, to: 12 });
  editor.commands.toggleItalic();
  editor.commands.setTextSelection({ from: 13, to: 17 });
  editor.commands.setLink({ href: 'https://vezdepost.ru' });
  editor.commands.setTextSelection(editor.state.doc.content.size);
  editor.commands.splitBlock();
  editor.commands.insertContent('one');
  editor.commands.splitSelectedLines();
  editor.commands.toggleBulletList();
  editor.commands.splitListItem('listItem');
  editor.commands.insertContent('two');
  editor.commands.splitListItem('listItem');
  editor.commands.liftListItem('listItem');
  editor.commands.insertContent('three');
  editor.commands.splitSelectedLines();
  editor.commands.toggleOrderedList();
  return editor.getHTML();
};

describe('mobile editor text model', () => {
  it('produces the same HTML as the desktop editor for the same input', () => {
    const desktop = typeFormattedPost(desktopEditor());
    const phone = typeFormattedPost(mobileEditor());
    expect(phone).toBe(desktop);
    expect(phone).toBe(
      '<p><strong>Bold</strong> <em>italic</em> <a target="_blank" rel="noopener noreferrer nofollow" href="https://vezdepost.ru">link</a></p>' +
        '<ul><li><p>one</p></li><li><p>two</p></li></ul>' +
        '<ol><li><p>three</p></li></ol>'
    );
  });

  it('opens a phone post in the desktop editor without loss', () => {
    const phone = typeFormattedPost(mobileEditor());
    expect(desktopEditor(phone).getHTML()).toBe(phone);
  });

  it('has no underline, strike or heading on the phone', () => {
    const editor = mobileEditor('<p>text</p>');
    editor.commands.selectAll();
    expect(editor.commands.toggleUnderline()).toBe(false);
    expect(editor.commands.toggleStrike()).toBe(false);
    expect(editor.commands.toggleHeading({ level: 2 })).toBe(false);
    expect(editor.getHTML()).toBe('<p>text</p>');
  });

  it('turns shared plain text into paragraphs like a desktop paste', () => {
    const shared = 'a <b>x</b>\nnext line\n\nb & c';
    const desktop = desktopEditor('');
    desktop.commands.insertContent(plainTextToParagraphs(shared));
    expect(textToEditorHtml(shared)).toBe(desktop.getHTML());
    expect(textToEditorHtml(shared)).toBe(
      '<p>a &lt;b&gt;x&lt;/b&gt;<br>next line</p><p>b &amp; c</p>'
    );
    expect(textToEditorHtml('  \n ')).toBe('');
  });

  it('reports an empty editor as empty html and its text with line breaks', () => {
    expect(editorValue(mobileEditor())).toEqual({ html: '', text: '' });
    expect(
      editorValue(mobileEditor('<p>one</p><ul><li><p>two</p></li></ul>'))
    ).toEqual({
      html: '<p>one</p><ul><li><p>two</p></li></ul>',
      text: 'one\ntwo',
    });
  });
});

describe('MobileEditor panel', () => {
  const setup = async (html = '<p>Привет мир</p>') => {
    const onChange = vi.fn();
    render(<MobileEditor html={html} onChange={onChange} />);
    const dom = await waitFor(() => {
      const found = document.querySelector('.ProseMirror') as any;
      expect(found?.editor).toBeTruthy();
      return found;
    });
    return { editor: dom.editor as Editor, onChange };
  };
  const lastHtml = (onChange: ReturnType<typeof vi.fn>) =>
    onChange.mock.calls[onChange.mock.calls.length - 1][0].html;

  it('asks for the address in a field browsers do not autofill', async () => {
    const { editor } = await setup();
    act(() => {
      editor.commands.setTextSelection({ from: 8, to: 11 });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    const input = screen.getByLabelText('Адрес ссылки') as HTMLInputElement;
    expect(input.getAttribute('type')).toBe('search');
    expect(input.inputMode).toBe('url');
    expect(input.getAttribute('enterkeyhint')).toBe('done');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.name).toBe('post-link');
    expect(input.form?.noValidate).toBe(true);
  });

  it('sets the link when Enter submits the address', async () => {
    const { editor, onChange } = await setup();
    act(() => {
      editor.commands.setTextSelection({ from: 8, to: 11 });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    const input = screen.getByLabelText('Адрес ссылки') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'vezdepost.ru' } });
    // jsdom has no implicit submission: Enter in a one-line field submits the
    // form through its submit button, which is what requestSubmit() does.
    expect(input.tagName).toBe('INPUT');
    act(() => input.form!.requestSubmit());
    expect(lastHtml(onChange)).toContain('href="https://vezdepost.ru">мир</a>');
  });

  it('shows five buttons of at least 44px', async () => {
    await setup();
    const toolbar = screen.getByRole('toolbar', { name: 'Оформление текста' });
    const buttons = toolbar.querySelectorAll('button');
    expect([...buttons].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Жирный',
      'Курсив',
      'Ссылка',
      'Список',
      'Нумерованный список',
    ]);
    buttons.forEach((b) => {
      expect(b.className).toContain('min-w-[44px]');
      expect(b.className).toContain('h-[44px]');
    });
  });

  it('makes the selection bold and italic', async () => {
    const { editor, onChange } = await setup();
    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 7 });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Жирный' }));
    expect(lastHtml(onChange)).toBe('<p><strong>Привет</strong> мир</p>');
    expect(
      screen
        .getByRole('button', { name: 'Жирный' })
        .getAttribute('aria-pressed')
    ).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Курсив' }));
    expect(lastHtml(onChange)).toBe(
      '<p><strong><em>Привет</em></strong> мир</p>'
    );
  });

  it('links the selection through the link sheet and removes it again', async () => {
    const { editor, onChange } = await setup();
    act(() => {
      editor.commands.setTextSelection({ from: 8, to: 11 });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    fireEvent.change(screen.getByLabelText('Адрес ссылки'), {
      target: { value: 'https://vezdepost.ru' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }));
    expect(lastHtml(onChange)).toBe(
      '<p>Привет <a target="_blank" rel="noopener noreferrer nofollow" href="https://vezdepost.ru">мир</a></p>'
    );

    act(() => {
      editor.commands.setTextSelection(9);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    expect(
      (screen.getByLabelText('Адрес ссылки') as HTMLInputElement).value
    ).toBe('https://vezdepost.ru');
    fireEvent.click(screen.getByRole('button', { name: 'Убрать ссылку' }));
    expect(lastHtml(onChange)).toBe('<p>Привет мир</p>');
  });

  it('inserts a linked address when nothing is selected', async () => {
    const { editor, onChange } = await setup('<p>Сайт: </p>');
    act(() => {
      editor.commands.setTextSelection(7);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    fireEvent.change(screen.getByLabelText('Адрес ссылки'), {
      target: { value: 'https://vezdepost.ru' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }));
    expect(lastHtml(onChange)).toContain(
      'href="https://vezdepost.ru">https://vezdepost.ru</a>'
    );
  });

  it('rejects addresses the desktop editor rejects and keeps the sheet open', async () => {
    const { editor, onChange } = await setup();
    for (const [selection, bad] of [
      [{ from: 8, to: 11 }, 'javascript:alert(1)'],
      [7, 'mailto:a@b.ru'],
      [7, 'tel:123'],
      [7, 'evil.app:run'],
      [{ from: 8, to: 11 }, 'привет мир'],
      [7, 'abc'],
      [7, 'a@b.ru'],
      [7, 'http://'],
      [7, 'http://localhost:3000'],
      [7, '192.168.0.1'],
      [7, '1.5'],
    ] as const) {
      act(() => {
        editor.commands.setTextSelection(selection);
      });
      fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
      fireEvent.change(screen.getByLabelText('Адрес ссылки'), {
        target: { value: bad },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Готово' }));
      expect(screen.getByRole('alert').textContent).toBe(
        'Нужен адрес сайта, например vezdepost.ru'
      );
      expect(editor.getHTML()).toBe('<p>Привет мир</p>');
      fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    }
    expect(onChange).not.toHaveBeenCalled();
  });

  it('accepts a bare domain and links it over https', async () => {
    const { editor, onChange } = await setup();
    act(() => {
      editor.commands.setTextSelection({ from: 8, to: 11 });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    fireEvent.change(screen.getByLabelText('Адрес ссылки'), {
      target: { value: 'vezdepost.ru' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }));
    expect(lastHtml(onChange)).toContain('href="https://vezdepost.ru">мир</a>');
    expect(
      document.querySelector('form input') as HTMLInputElement | null
    ).toBeNull();
  });

  it('accepts a Cyrillic domain', async () => {
    const { editor, onChange } = await setup();
    act(() => {
      editor.commands.setTextSelection({ from: 8, to: 11 });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    fireEvent.change(screen.getByLabelText('Адрес ссылки'), {
      target: { value: 'пример.рф' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }));
    expect(lastHtml(onChange)).toContain('href="https://пример.рф">мир</a>');
  });

  it.each([
    // the text was the address itself
    ['https://old.ru', 'https://vezdepost.ru/blog'],
    ['old.ru', 'https://vezdepost.ru/blog'],
    // own words stay
    ['наш сайт', 'наш сайт'],
  ])('a new address of the link «%s» leaves the text «%s»', async (was, is) => {
    const { editor, onChange } = await setup(
      `<p>Сайт <a href="https://old.ru"><strong>${was}</strong></a> тут</p>`
    );
    act(() => {
      editor.commands.setTextSelection(8);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    fireEvent.change(screen.getByLabelText('Адрес ссылки'), {
      target: { value: 'vezdepost.ru/blog' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }));
    expect(lastHtml(onChange)).toBe(
      `<p>Сайт <a target="_blank" rel="noopener noreferrer nofollow" href="https://vezdepost.ru/blog"><strong>${is}</strong></a> тут</p>`
    );
  });

  const openSheet = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
  const enter = (address: string) => {
    fireEvent.change(screen.getByLabelText('Адрес ссылки'), {
      target: { value: address },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }));
  };

  it.each([
    ['https://old.ru', 'old.ru', 'https://old.ru', 'old.ru'],
    ['https://old.ru/', 'old.ru', 'https://new.ru', 'https://new.ru'],
  ])(
    'the link %s shown as %s and set to %s reads %s',
    async (href, was, next, is) => {
      const { editor } = await setup(`<p><a href="${href}">${was}</a></p>`);
      act(() => {
        editor.commands.setTextSelection(3);
      });
      openSheet();
      enter(next);
      expect(editor.getText()).toBe(is);
    }
  );

  it('links the same word when the text changes under the address field', async () => {
    const { editor, onChange } = await setup();
    act(() => {
      editor.commands.setTextSelection({ from: 8, to: 11 });
    });
    openSheet();
    act(() => {
      editor.commands.deleteRange({ from: 1, to: 8 });
    });
    enter('vezdepost.ru');
    expect(lastHtml(onChange)).toContain('href="https://vezdepost.ru">мир</a>');
  });

  it('closes the address field when the draft is replaced, and tells about it', async () => {
    const onLinkSheet = vi.fn();
    const props = { onChange: vi.fn(), onLinkSheet };
    const { rerender } = render(
      <MobileEditor html="<p>Привет мир</p>" {...props} />
    );
    await waitFor(() =>
      expect(
        (document.querySelector('.ProseMirror') as any)?.editor
      ).toBeTruthy()
    );
    openSheet();
    expect(onLinkSheet).toHaveBeenLastCalledWith(true);
    rerender(<MobileEditor html="" {...props} />);
    expect(screen.queryByLabelText('Адрес ссылки')).toBeNull();
    expect(onLinkSheet).toHaveBeenLastCalledWith(false);
  });

  it('keeps the line being typed above everything on the keyboard', async () => {
    const viewport = Object.assign(new EventTarget(), {
      height: window.innerHeight - 300,
      offsetTop: 0,
    });
    vi.stubGlobal('visualViewport', viewport);
    const height = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(136);
    try {
      render(<MobileEditor html="" onChange={vi.fn()} dockOffset={180} />);
      const dom = await waitFor(() => {
        const found = document.querySelector('.ProseMirror') as any;
        expect(found?.editor).toBeTruthy();
        return found;
      });
      act(() => void dom.editor.emit('focus', { editor: dom.editor }));
      const margin = () =>
        dom.editor.view.someProp('scrollThreshold').bottom as number;
      expect(margin()).toBeGreaterThanOrEqual(316);
      // a phone on its side: no room for the panel, the line must not jump
      act(() => {
        viewport.height = 160;
        viewport.dispatchEvent(new Event('resize'));
      });
      expect(margin()).toBeLessThanOrEqual(110);
      expect(
        screen.getByRole('toolbar').parentElement!.className
      ).not.toContain('fixed');
    } finally {
      height.mockRestore();
      vi.stubGlobal('visualViewport', undefined);
    }
  });

  it('sits on the publish button while the keyboard is open', async () => {
    const viewport = Object.assign(new EventTarget(), {
      height: window.innerHeight - 300,
      offsetTop: 0,
    });
    vi.stubGlobal('visualViewport', viewport);
    try {
      render(<MobileEditor html="" onChange={vi.fn()} dockOffset={90} />);
      const dom = await waitFor(() => {
        const found = document.querySelector('.ProseMirror') as any;
        expect(found?.editor).toBeTruthy();
        return found;
      });
      act(() => void dom.editor.emit('focus', { editor: dom.editor }));
      const dock = screen.getByRole('toolbar').parentElement!;
      expect(dock.className).toContain('fixed');
      expect(dock.style.bottom).toBe('390px');

      // the address field takes the focus and stays above the button too
      fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
      act(() => void dom.editor.emit('blur', { editor: dom.editor }));
      const sheet = document.querySelector('form')!.parentElement!;
      expect(sheet.className).toContain('fixed');
      expect(sheet.style.bottom).toBe('390px');
    } finally {
      vi.stubGlobal('visualViewport', undefined);
    }
  });

  it.each(['vezdepost.ru:8080', 'vezdepost.ru:8080/x?a=1'])(
    'takes the port of %s for a port, not for a scheme',
    async (address) => {
      const { editor, onChange } = await setup();
      act(() => {
        editor.commands.setTextSelection({ from: 8, to: 11 });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
      fireEvent.change(screen.getByLabelText('Адрес ссылки'), {
        target: { value: address },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Готово' }));
      expect(lastHtml(onChange)).toContain(`href="https://${address}">мир</a>`);
    }
  );

  it('turns lines into bulleted and numbered lists', async () => {
    const { editor, onChange } = await setup('<p>один</p><p>два</p>');
    act(() => {
      editor.commands.selectAll();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Список' }));
    expect(lastHtml(onChange)).toBe(
      '<ul><li><p>один</p></li><li><p>два</p></li></ul>'
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Нумерованный список' })
    );
    expect(lastHtml(onChange)).toBe(
      '<ol><li><p>один</p></li><li><p>два</p></li></ol>'
    );
  });

  it('replaces its content when the screen resets the draft', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MobileEditor html="<p>Пост</p>" onChange={onChange} />
    );
    const dom = await waitFor(() => {
      const found = document.querySelector('.ProseMirror') as any;
      expect(found?.editor).toBeTruthy();
      return found;
    });
    rerender(<MobileEditor html="" onChange={onChange} />);
    expect((dom.editor as Editor).isEmpty).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });
});
