// @vitest-environment jsdom

import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import HardBreak from '@tiptap/extension-hard-break';
import Italic from '@tiptap/extension-italic';
import Paragraph from '@tiptap/extension-paragraph';
import Strike from '@tiptap/extension-strike';
import Text from '@tiptap/extension-text';
import { Slice } from '@tiptap/pm/model';
import { describe, expect, it, vi } from 'vitest';
import {
  plainTextToParagraphs,
  PlainTextPasteExtension,
} from './plain-text-paste.extension';

class TestDataTransfer {
  private readonly data = new Map<string, string>();
  readonly items: Array<{ kind: string }> = [];

  getData(type: string) {
    return this.data.get(type) ?? '';
  }

  setData(type: string, value: string) {
    this.data.set(type, value);
  }
}

class TestClipboardEvent extends Event {
  readonly clipboardData: TestDataTransfer | null;

  constructor(
    type: string,
    init?: EventInit & { clipboardData?: TestDataTransfer }
  ) {
    super(type, init);
    this.clipboardData = init?.clipboardData ?? null;
  }
}

vi.stubGlobal('DataTransfer', TestDataTransfer);
vi.stubGlobal('ClipboardEvent', TestClipboardEvent);

const dispatchPaste = (editor: Editor, text: string) => {
  const clipboardData = new TestDataTransfer();
  clipboardData.setData('text/plain', text);
  const event = new TestClipboardEvent('paste', {
    bubbles: true,
    cancelable: true,
    clipboardData,
  });

  return !editor.view.dom.dispatchEvent(event);
};

const paragraph = (...lines: string[]) => ({
  type: 'paragraph',
  ...(lines.length
    ? {
        content: lines.flatMap((line, index) => [
          ...(index ? [{ type: 'hardBreak' }] : []),
          { type: 'text', text: line },
        ]),
      }
    : {}),
});

const paste = (
  editor: Editor,
  text: string,
  items: Array<{ kind: string }> = [],
  html = ''
) => {
  let handled = false;

  editor.view.someProp('handlePaste', (handler) => {
    handled =
      handler(
        editor.view,
        {
          clipboardData: {
            getData: (type: string) =>
              type === 'text/plain' ? text : type === 'text/html' ? html : '',
            items,
          },
        } as unknown as ClipboardEvent,
        Slice.empty
      ) || handled;

    return handled;
  });

  return handled;
};

describe('plainTextToParagraphs', () => {
  it('keeps a single line break inside the paragraph', () => {
    expect(plainTextToParagraphs('first\nsecond\nthird')).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'first' },
          { type: 'hardBreak' },
          { type: 'text', text: 'second' },
          { type: 'hardBreak' },
          { type: 'text', text: 'third' },
        ],
      },
    ]);
  });

  it('starts a new paragraph at a blank line', () => {
    expect(plainTextToParagraphs('first\nsecond\n\nthird\nfourth')).toEqual([
      paragraph('first', 'second'),
      paragraph('third', 'fourth'),
    ]);
  });

  it('keeps every extra blank line as an empty paragraph', () => {
    expect(plainTextToParagraphs('\nfirst\n\n\n• second 🚀\n')).toEqual([
      paragraph(),
      paragraph('first'),
      paragraph(),
      paragraph('• second 🚀'),
    ]);
  });

  it('treats a whitespace-only line as a blank line', () => {
    expect(plainTextToParagraphs('first\n \t\nsecond')).toEqual([
      paragraph('first'),
      paragraph('second'),
    ]);
  });

  it('normalizes CRLF and CR line endings', () => {
    expect(plainTextToParagraphs('first\r\nsecond\r\rthird\r')).toEqual([
      paragraph('first', 'second'),
      paragraph('third'),
    ]);
  });

  it('keeps Markdown markers literal', () => {
    expect(plainTextToParagraphs('**bold**')).toEqual([paragraph('**bold**')]);
  });
});

describe('PlainTextPasteExtension', () => {
  const createEditor = () =>
    new Editor({
      extensions: [Document, Paragraph, Text, HardBreak, PlainTextPasteExtension],
      content: '<p>replace me</p>',
    });

  it('replaces the selection, keeping line breaks and paragraphs apart', () => {
    const editor = createEditor();
    editor.commands.selectAll();

    expect(paste(editor, 'first\nsecond\n\nthird')).toBe(true);
    expect(editor.getHTML()).toBe('<p>first<br>second</p><p>third</p>');

    editor.destroy();
  });

  it('does not intercept clipboard payloads containing files', () => {
    const editor = createEditor();

    expect(paste(editor, 'caption', [{ kind: 'file' }])).toBe(false);
    expect(editor.getHTML()).toBe('<p>replace me</p>');

    editor.destroy();
  });

  it('does not flatten a rich HTML clipboard payload to plain text', () => {
    const editor = createEditor();

    expect(paste(editor, 'soft', [], '<p><em>soft</em></p>')).toBe(false);
    expect(editor.getHTML()).toBe('<p>replace me</p>');

    editor.destroy();
  });

  it('applies enabled native paste rules while preserving paragraph breaks', () => {
    const editor = new Editor({
      extensions: [
        Document,
        Paragraph,
        Text,
        HardBreak,
        Italic,
        Strike,
        PlainTextPasteExtension.configure({ applyPasteRules: true }),
      ],
      content: '<p>replace me</p>',
    });
    editor.commands.selectAll();

    expect(paste(editor, '*soft* ~~gone~~\nline\n\nnext')).toBe(false);
    expect(dispatchPaste(editor, '*soft* ~~gone~~\nline\n\nnext')).toBe(true);
    expect(editor.getHTML()).toBe(
      '<p><em>soft</em> <s>gone</s><br>line</p><p>next</p>'
    );

    editor.destroy();
  });

  it('does not intercept an empty plain-text payload', () => {
    const editor = createEditor();

    expect(paste(editor, '')).toBe(false);
    expect(editor.getHTML()).toBe('<p>replace me</p>');

    editor.destroy();
  });

  it('keeps the line breaks of a rich clipboard payload instead of gluing the lines', () => {
    const editor = createEditor();
    editor.commands.selectAll();

    editor.view.pasteHTML('first<br>second<br><br>third');
    expect(editor.getHTML()).toBe('<p>first<br>second<br><br>third</p>');

    editor.destroy();
  });

  it('breaks the line inside the paragraph on Shift+Enter', () => {
    const editor = createEditor();
    editor.commands.setContent('<p>first</p>');
    editor.commands.focus('end');

    editor.view.dom.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
    editor.commands.insertContent('second');
    expect(editor.getHTML()).toBe('<p>first<br>second</p>');

    editor.destroy();
  });
});
