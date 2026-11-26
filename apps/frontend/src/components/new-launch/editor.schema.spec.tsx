// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import React, { createRef } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolvePlatformCapabilityV2 } from '@gitroom/helpers/utils/platform.capability.resolver';
import type { TextFieldCapability } from '@gitroom/helpers/utils/platform.capability.types';

vi.stubGlobal('React', React);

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

const { launchStoreState } = vi.hoisted(() => ({
  launchStoreState: {
    current: 'global',
    internal: [] as any[],
    global: [] as any[],
    comments: true,
    selectedIntegrations: [] as any[],
    chars: {},
    dummy: false,
    editor: 'normal',
    loaded: true,
    isCreateSet: false,
    setGlobalValueText: vi.fn(),
    setInternalValueText: vi.fn(),
    addRemoveInternal: vi.fn(),
    setCurrent: vi.fn(),
    addInternalValue: vi.fn(),
    addGlobalValue: vi.fn(),
    setInternalValueMedia: vi.fn(),
    appendInternalValueMedia: vi.fn(),
    appendGlobalValueMedia: vi.fn(),
    setGlobalValueMedia: vi.fn(),
    changeOrderGlobal: vi.fn(),
    changeOrderInternal: vi.fn(),
    deleteGlobalValue: vi.fn(),
    deleteInternalValue: vi.fn(),
    setGlobalValue: vi.fn(),
    setInternalValue: vi.fn(),
    setInternalDelay: vi.fn(),
    setGlobalDelay: vi.fn(),
    postComment: vi.fn(),
    setLoaded: vi.fn(),
  },
}));

vi.mock('emoji-picker-react', () => ({
  default: (): null => null,
  Theme: { DARK: 'dark' },
}));
vi.mock('@copilotkit/react-core', () => ({
  useCopilotAction: vi.fn(),
  useCopilotReadable: vi.fn(),
}));
vi.mock('react-dropzone', () => ({
  useDropzone: () => ({
    getRootProps: () => ({}),
    isDragActive: false,
  }),
}));
vi.mock('@uppy/react', () => ({ Dashboard: (): null => null }));
vi.mock('@gitroom/frontend/components/signature', async () => {
  const ReactModule = await import('react');
  return {
    SignatureBox: ({ editor }: { editor?: any }) =>
      ReactModule.createElement(
        'button',
        {
          onClick: () => {
            editor?.commands.focus('end');
            editor?.commands.insertContent(' edited');
          },
        },
        'Insert test signature'
      ),
  };
});
vi.mock('@gitroom/frontend/components/media/media.component', () => ({
  MultiMediaComponent: ({ toolBar }: { toolBar?: any }) => toolBar || null,
}));
vi.mock('@gitroom/frontend/components/launches/up.down.arrow', () => ({
  UpDownArrow: (): null => null,
}));
vi.mock('@gitroom/frontend/components/media/new.uploader', () => ({
  useUppyUploader: () => ({
    addFile: vi.fn(),
    clear: vi.fn(),
  }),
}));
vi.mock('@gitroom/react/toaster/toaster', () => ({
  useToaster: () => ({ show: vi.fn() }),
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => vi.fn(),
}));
vi.mock('@gitroom/frontend/components/new-launch/store', () => ({
  useLaunchStore: (selector: (state: any) => unknown) =>
    selector(launchStoreState),
}));
vi.mock(
  '@gitroom/frontend/components/launches/helpers/use.existing.data',
  () => ({ useExistingData: () => ({}) })
);
vi.mock('@gitroom/react/helpers/delete.dialog', () => ({
  deleteDialog: vi.fn(),
}));

import { Editor, EditorWrapper, OnlyEditor } from './editor';
import { resolveEditorCapabilityV2 } from './platform.editor.capabilities';

afterEach(() => {
  cleanup();
  launchStoreState.current = 'global';
  launchStoreState.internal = [];
  launchStoreState.global = [];
  launchStoreState.selectedIntegrations = [];
  Object.values(launchStoreState)
    .filter((value) => typeof value === 'function')
    .forEach((mock) => (mock as ReturnType<typeof vi.fn>).mockClear());
});

const renderEditor = async (
  capabilities: Pick<TextFieldCapability, 'formatting'>,
  value = '<p></p>'
) => {
  const ref = createRef<{ editor: any }>();
  const result = render(
    <OnlyEditor
      ref={ref}
      capability={capabilities}
      value={value}
      onChange={() => undefined}
    />
  );
  await waitFor(() => expect(ref.current?.editor).toBeTruthy());
  return { ...result, editor: ref.current!.editor };
};

const resolvedCapability = (
  identifier: string,
  editor: 'none' | 'normal' | 'markdown' | 'html' = 'normal'
) =>
  resolvePlatformCapabilityV2({
    identifier,
    settings: {},
    media: [],
    adapter: { editor, maximum: 1_000, stripRawUrls: false },
  });

const resolvedField = (
  identifier: string,
  editor: 'none' | 'normal' | 'markdown' | 'html' = 'normal'
) => resolvedCapability(identifier, editor).fields[0];

const renderPlainEditor = (value = '<p></p>') =>
  renderEditor(resolvedField('linkedin'), value);

const typeText = (editor: any, text: string): boolean => {
  const { from, to } = editor.state.selection;
  let handled = false;
  editor.view.someProp('handleTextInput', (handler: any) => {
    handled = handler(editor.view, from, to, text) || handled;
    return handled;
  });
  if (!handled) {
    editor.view.dispatch(editor.state.tr.insertText(text, from, to));
  }
  return handled;
};

const pastePlainText = (editor: any, text: string): boolean => {
  const clipboardData = new TestDataTransfer();
  clipboardData.setData('text/plain', text);
  const event = new TestClipboardEvent('paste', {
    bubbles: true,
    cancelable: true,
    clipboardData,
  });

  return !editor.view.dom.dispatchEvent(event);
};

describe('canonical editor schema and creation policy', () => {
  it('shows the new formatting controls only for a natively capable destination', async () => {
    const telegram = resolveEditorCapabilityV2(
      'telegram-account',
      [
        {
          integration: {
            id: 'telegram-account',
            identifier: 'telegram',
            name: 'Telegram',
            capabilitiesV2: resolvedCapability('telegram'),
          },
          settings: {},
        } as any,
      ],
      [],
      '<p>Text</p>',
      []
    );
    const rich = render(
      <Editor
        identifier="telegram-account"
        editorCapability={telegram}
        comments={true}
        selectedIntegration={[]}
        onChange={() => undefined}
        setImages={() => undefined}
        value="<p>Text</p>"
        totalPosts={1}
        dummy={false}
      />
    );

    await waitFor(() =>
      expect(
        rich.container.querySelector('[data-tooltip-content="Italic"]')
      ).toBeTruthy()
    );
    expect(
      rich.container.querySelector('[data-tooltip-content="Strikethrough"]')
    ).toBeTruthy();
    expect(
      rich.container.querySelector('[data-tooltip-content="Numbered list"]')
    ).toBeTruthy();

    rich.unmount();
    const plainCapability = resolveEditorCapabilityV2(
      'linkedin-account',
      [
        {
          integration: {
            id: 'linkedin-account',
            identifier: 'linkedin',
            name: 'LinkedIn',
            capabilitiesV2: resolvedCapability('linkedin'),
          },
          settings: {},
        } as any,
      ],
      [],
      '<p>Text</p>',
      []
    );
    const plain = render(
      <Editor
        identifier="linkedin-account"
        editorCapability={plainCapability}
        comments={true}
        selectedIntegration={[]}
        onChange={() => undefined}
        setImages={() => undefined}
        value="<p>Text</p>"
        totalPosts={1}
        dummy={false}
      />
    );

    await waitFor(() =>
      expect(
        plain.container.querySelector('[contenteditable="true"]')
      ).toBeTruthy()
    );

    expect(
      plain.container.querySelector('[data-tooltip-content="Italic"]')
    ).toBeNull();
    expect(
      plain.container.querySelector('[data-tooltip-content="Strikethrough"]')
    ).toBeNull();
    expect(
      plain.container.querySelector('[data-tooltip-content="Numbered list"]')
    ).toBeNull();
  });

  it('blocks direct commands and shortcuts for plain inline formatting', async () => {
    const capabilities: Pick<TextFieldCapability, 'formatting'> = {
      formatting: {
        bold: 'plain',
        underline: 'plain',
        italic: 'plain',
        strike: 'plain',
        links: 'plain',
        lists: 'plain',
        orderedLists: 'plain',
        headings: 'plain',
      },
    };
    const { editor } = await renderEditor(capabilities, '<p>Text</p>');
    let boldResult: boolean | undefined;
    let underlineResult: boolean | undefined;

    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 5 });
      boldResult = editor.commands.setBold();
      underlineResult = editor.commands.setUnderline();
      editor.commands.keyboardShortcut('Mod-b');
      editor.commands.keyboardShortcut('Mod-u');
    });

    expect(boldResult).toBe(false);
    expect(underlineResult).toBe(false);
    expect(editor.getHTML()).toBe('<p>Text</p>');
  });

  it('keeps the canonical editor and HTML stable when TikTok media changes the active variant', async () => {
    const selectedIntegration = {
      integration: {
        id: 'tiktok-account',
        identifier: 'tiktok',
        name: 'TikTok',
        capabilitiesV2: resolvePlatformCapabilityV2({
          identifier: 'tiktok',
          settings: {},
          media: [],
        }),
      },
      settings: {},
    } as any;
    const value = '<p><strong>Keep canonical HTML</strong></p>';
    const videoMedia = [{ path: 'clip.mp4' }];
    const photoMedia = [{ path: 'photo.jpg' }];
    const videoCapability = resolveEditorCapabilityV2(
      'tiktok-account',
      [selectedIntegration],
      [],
      value,
      videoMedia
    );
    const photoCapability = resolveEditorCapabilityV2(
      'tiktok-account',
      [selectedIntegration],
      [],
      value,
      photoMedia
    );
    const onChange = vi.fn();
    const view = render(
      <Editor
        identifier="tiktok-account"
        editorCapability={videoCapability}
        comments={true}
        chars={{}}
        selectedIntegration={[selectedIntegration]}
        onChange={onChange}
        value={value}
        pictures={videoMedia}
        totalPosts={1}
        dummy={false}
      />
    );
    const editable = await waitFor(() => {
      const element = view.container.querySelector<HTMLElement>(
        '[contenteditable="true"]'
      );
      expect(element).toBeTruthy();
      return element!;
    });

    view.rerender(
      <Editor
        identifier="tiktok-account"
        editorCapability={photoCapability}
        comments={true}
        chars={{}}
        selectedIntegration={[selectedIntegration]}
        onChange={onChange}
        value={value}
        pictures={photoMedia}
        totalPosts={1}
        dummy={false}
      />
    );

    await waitFor(() =>
      expect(
        view.container.querySelector<HTMLElement>('[contenteditable="true"]')
      ).toBe(editable)
    );
    expect(editable.innerHTML).toContain(
      '<strong>Keep canonical HTML</strong>'
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it('switches exact same-provider owners before emitting the first edit', async () => {
    const capabilitiesV2 = resolvedCapability('linkedin');
    const first = {
      integration: {
        id: 'linkedin-first',
        identifier: 'linkedin',
        name: 'First LinkedIn',
        capabilitiesV2,
      },
      settings: {},
    } as any;
    const second = {
      integration: {
        id: 'linkedin-second',
        identifier: 'linkedin',
        name: 'Second LinkedIn',
        capabilitiesV2,
      },
      settings: {},
    } as any;
    launchStoreState.current = first.integration.id;
    launchStoreState.selectedIntegrations = [first, second];
    launchStoreState.global = [
      {
        id: 'shared-post-id',
        content: '<p>Global content</p>',
        delay: 0,
        media: [],
      },
    ];
    launchStoreState.internal = [
      {
        integration: first.integration,
        integrationValue: [
          {
            id: 'shared-post-id',
            content: '<p>First account</p>',
            delay: 0,
            media: [],
          },
        ],
      },
      {
        integration: second.integration,
        integrationValue: [
          {
            id: 'shared-post-id',
            content: '<p>Second account</p>',
            delay: 0,
            media: [],
          },
        ],
      },
    ];

    const view = render(<EditorWrapper totalPosts={1} value="" />);
    await screen.findByText('First account');

    launchStoreState.current = second.integration.id;
    view.rerender(<EditorWrapper totalPosts={1} value="" />);

    const editable = await waitFor(() => {
      const element = view.container.querySelector<HTMLElement>(
        '[contenteditable="true"]'
      );
      expect(element).toBeTruthy();
      return element!;
    });
    expect.soft(editable.textContent).toBe('Second account');

    fireEvent.click(
      screen.getByRole('button', { name: 'Insert test signature' })
    );

    await waitFor(() =>
      expect(launchStoreState.setInternalValueText).toHaveBeenCalled()
    );
    expect(launchStoreState.setInternalValueText).toHaveBeenLastCalledWith(
      'linkedin-second',
      0,
      '<p>Second account edited</p>'
    );

    launchStoreState.internal[1].integrationValue[0].content =
      '<p>Second account edited</p>';
    view.rerender(<EditorWrapper totalPosts={1} value="" />);

    expect(
      view.container.querySelector<HTMLElement>('[contenteditable="true"]')
    ).toBe(editable);
  });

  it('customizes the exact global account when duplicate providers are selected', async () => {
    const first = {
      integration: {
        id: 'pinterest-first',
        identifier: 'pinterest',
        capabilitiesV2: resolvedCapability('pinterest'),
      },
      settings: {},
    } as any;
    const second = {
      integration: {
        id: 'pinterest-second',
        identifier: 'pinterest',
        capabilitiesV2: resolvedCapability('pinterest'),
      },
      settings: {},
    } as any;
    launchStoreState.selectedIntegrations = [first, second];
    launchStoreState.internal = [
      { integration: first.integration, integrationValue: [] },
    ];
    launchStoreState.global = [
      {
        id: 'post',
        content: '<p><a href="https://example.com">Link</a></p>',
        delay: 0,
        media: [],
      },
    ];

    render(<EditorWrapper totalPosts={1} value="" />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Customize for pinterest',
      })
    );

    expect(launchStoreState.addRemoveInternal).toHaveBeenCalledWith(
      'pinterest-second'
    );
    expect(launchStoreState.setCurrent).toHaveBeenCalledWith(
      'pinterest-second'
    );
  });

  it('preserves canonical inline, link, heading, and list markup while editing a plain profile', async () => {
    const { editor } = await renderPlainEditor(
      '<h2>Title <a href="https://example.com">linked</a></h2>' +
        '<p><em>soft</em> <s>gone</s></p>' +
        '<ul><li><p>First item</p></li></ul>' +
        '<ol start="3"><li><p>First numbered item</p></li></ol><p>Tail</p>'
    );

    act(() => {
      editor.commands.focus('end');
      editor.commands.insertContent(' edited');
    });

    expect(editor.getHTML()).toBe(
      '<h2>Title <a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com">linked</a></h2>' +
        '<p><em>soft</em> <s>gone</s></p>' +
        '<ul><li><p>First item</p></li></ul>' +
        '<ol start="3"><li><p>First numbered item</p></li></ol><p>Tail edited</p>'
    );
  });

  it('round-trips pasted italic, strike, and ordered-list markup', async () => {
    const { editor } = await renderPlainEditor();

    act(() => {
      editor.commands.insertContent(
        '<p><em>soft</em> <s>gone</s></p>' +
          '<ol><li><p>First</p></li><li><p>Second</p></li></ol>'
      );
    });

    expect(editor.getHTML()).toBe(
      '<p><em>soft</em> <s>gone</s></p>' +
        '<ol><li><p>First</p></li><li><p>Second</p></li></ol>'
    );
  });

  it.each([
    ['italic', '<p>*soft</p>', '*', '<p><em>soft</em></p>'],
    ['strike', '<p>~~gone~</p>', '~', '<p><s>gone</s></p>'],
    ['ordered list', '<p>3.</p>', ' ', '<ol start="3"><li><p></p></li></ol>'],
  ] as const)(
    'applies the native %s input rule without enabling it for a plain destination',
    async (_name, initial, input, nativeHtml) => {
      const rich = await renderEditor(
        resolvedField('rich-profile', 'html'),
        initial
      );
      act(() => {
        rich.editor.commands.focus('end');
        typeText(rich.editor, input);
      });
      expect(rich.editor.getHTML()).toBe(nativeHtml);
      rich.unmount();

      const plain = await renderPlainEditor(initial);
      act(() => {
        plain.editor.commands.focus('end');
        typeText(plain.editor, input);
      });
      expect(plain.editor.getHTML()).toBe(
        initial.replace('</p>', `${input}</p>`)
      );
    }
  );

  it('keeps pasted Markdown markers literal in a plain destination', async () => {
    const { editor } = await renderPlainEditor('<p>Replace me</p>');

    act(() => {
      editor.commands.selectAll();
      expect(pastePlainText(editor, '*soft* ~~gone~~\n3. Item')).toBe(true);
    });

    expect(editor.getHTML()).toBe('<p>*soft* ~~gone~~<br>3. Item</p>');
  });

  it('applies enabled paste rules in a rich destination', async () => {
    const { editor } = await renderEditor(
      resolvedField('rich-profile', 'html'),
      '<p>Replace me</p>'
    );

    act(() => {
      editor.commands.selectAll();
      expect(pastePlainText(editor, '*soft* ~~gone~~')).toBe(true);
    });

    expect(editor.getHTML()).toBe('<p><em>soft</em> <s>gone</s></p>');
  });

  it('does not create hidden link, heading, or list markup through editor rules and shortcuts', async () => {
    const listEditor = (await renderPlainEditor()).editor;

    act(() => {
      listEditor.commands.keyboardShortcut('Mod-Shift-8');
    });
    expect(listEditor.getHTML()).toBe('<p></p>');

    const headingEditor = (await renderPlainEditor()).editor;
    act(() => {
      headingEditor.commands.keyboardShortcut('Mod-Alt-1');
    });
    expect(headingEditor.getHTML()).toBe('<p></p>');

    const linkEditor = (await renderPlainEditor()).editor;
    act(() => {
      linkEditor.commands.insertContent('https://example.com ');
    });
    expect(linkEditor.getHTML()).toBe('<p>https://example.com </p>');
    expect(linkEditor.getHTML()).not.toContain('<a');
  });

  it.each([
    ['setBold', undefined],
    ['toggleBold', undefined],
    ['setUnderline', undefined],
    ['toggleUnderline', undefined],
    ['setItalic', undefined],
    ['toggleItalic', undefined],
    ['setStrike', undefined],
    ['toggleStrike', undefined],
    ['setLink', { href: 'https://example.com' }],
    ['toggleLink', { href: 'https://example.com' }],
    ['setHeading', { level: 1 }],
    ['toggleHeading', { level: 1 }],
    ['toggleBulletList', undefined],
    ['toggleOrderedList', undefined],
  ] as const)(
    'returns false without mutation for hidden %s commands',
    async (command, attributes) => {
      const capabilities = resolvedField('unsupported-profile', 'none');
      const { editor } = await renderEditor(capabilities, '<p>Text</p>');
      const originalHtml = editor.getHTML();
      let result: boolean | undefined;

      act(() => {
        editor.commands.setTextSelection({ from: 1, to: 5 });
        result = attributes
          ? editor.commands[command](attributes)
          : editor.commands[command]();
      });

      expect(result).toBe(false);
      expect(editor.getHTML()).toBe(originalHtml);
    }
  );

  it.each([
    ['unsetBold', '<p><strong>Text</strong></p>'],
    ['unsetUnderline', '<p><u>Text</u></p>'],
    ['unsetItalic', '<p><em>Text</em></p>'],
    ['unsetStrike', '<p><s>Text</s></p>'],
    ['unsetLink', '<p><a href="https://example.com">Text</a></p>'],
  ] as const)(
    'returns false without changing parsed canonical markup for hidden %s commands',
    async (command, value) => {
      const capabilities = resolvedField('unsupported-profile', 'none');
      const { editor } = await renderEditor(capabilities, value);
      const originalHtml = editor.getHTML();
      let result: boolean | undefined;

      act(() => {
        editor.commands.setTextSelection({ from: 1, to: 5 });
        result = editor.commands[command]();
      });

      expect(result).toBe(false);
      expect(editor.getHTML()).toBe(originalHtml);
    }
  );

  it('keeps direct unicode bold and underline commands available', async () => {
    const { editor } = await renderPlainEditor('<p>Text</p>');
    let boldResult: boolean | undefined;
    let underlineResult: boolean | undefined;

    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 5 });
      boldResult = editor.commands.setBold();
      underlineResult = editor.commands.setUnderline();
    });

    expect(boldResult).toBe(true);
    expect(underlineResult).toBe(true);
    expect(editor.getHTML()).toBe('<p><u><strong>Text</strong></u></p>');
  });

  it.each([
    ['setLink', { href: 'https://example.com' }, '<a'],
    ['setItalic', undefined, '<em>'],
    ['setStrike', undefined, '<s>'],
    ['setHeading', { level: 2 }, '<h2>'],
    ['toggleBulletList', undefined, '<ul>'],
    ['toggleOrderedList', undefined, '<ol>'],
  ] as const)(
    'keeps allowed native %s commands available',
    async (command, attributes, expectedMarkup) => {
      const capabilities = resolvedField('rich-profile', 'html');
      const { editor } = await renderEditor(capabilities, '<p>Text</p>');
      let result: boolean | undefined;

      act(() => {
        editor.commands.setTextSelection({ from: 1, to: 5 });
        result = attributes
          ? editor.commands[command](attributes)
          : editor.commands[command]();
      });

      expect(result).toBe(true);
      expect(editor.getHTML()).toContain(expectedMarkup);
    }
  );

  it('keeps unicode-supported bold and underline shortcuts editable on a plain profile', async () => {
    const { editor } = await renderPlainEditor('<p>Text</p>');

    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 5 });
      editor.commands.keyboardShortcut('Mod-b');
    });
    expect(editor.getHTML()).toBe('<p><strong>Text</strong></p>');

    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 5 });
      editor.commands.keyboardShortcut('Mod-u');
    });
    expect(editor.getHTML()).toBe('<p><u>Text</u></p>');
  });

  it.each([
    [
      'toggleBulletList',
      undefined,
      '<ul><li><p>One</p></li><li><p>Two</p></li><li><p>Three</p></li></ul>',
    ],
    [
      'toggleOrderedList',
      undefined,
      '<ol><li><p>One</p></li><li><p>Two</p></li><li><p>Three</p></li></ol>',
    ],
    ['toggleHeading', { level: 2 }, '<h2>One</h2><h2>Two</h2><h2>Three</h2>'],
    ['setHeading', { level: 2 }, '<h2>One</h2><h2>Two</h2><h2>Three</h2>'],
  ] as const)(
    'turns every selected line of a pasted block into its own item with %s',
    async (command, attributes, expected) => {
      const capabilities = resolvedField('rich-profile', 'html');
      const { editor } = await renderEditor(
        capabilities,
        '<p>One<br>Two<br>Three</p>'
      );
      let result: boolean | undefined;

      act(() => {
        editor.commands.selectAll();
        editor.commands.splitSelectedLines();
        result = attributes
          ? editor.commands[command](attributes)
          : editor.commands[command]();
      });

      expect(result).toBe(true);
      expect(editor.getHTML()).toBe(expected);
    }
  );

  it('shows the numbers of a numbered list in the composer and the preview', () => {
    // Tailwind preflight strips list markers: a numbered list was shown as
    // plain lines on prod (WOK-793, 2026-11-26)
    const globalStyles = readFileSync('apps/frontend/src/app/global.scss', 'utf8');

    expect(globalStyles).toMatch(
      /\.ProseMirror ol,\s*\.preview ol\s*{[^}]*list-style:\s*decimal;[^}]*padding-left:\s*20px;/
    );
    expect(globalStyles).toMatch(
      /\.preview ul,\s*\.preview ol,\s*\.preview li\s*{[^}]*white-space:\s*nowrap;/
    );
  });

  it('splits only the selected lines of a block before making a list', async () => {
    const capabilities = resolvedField('rich-profile', 'html');
    const { editor } = await renderEditor(
      capabilities,
      '<p>One<br>Two<br><strong>Three</strong><br>Four<br>Five</p><p>Next</p>'
    );

    act(() => {
      // from the middle of "Three" to the middle of "Four"
      editor.commands.setTextSelection({ from: 11, to: 17 });
      editor.commands.splitSelectedLines();
      editor.commands.toggleBulletList();
    });

    expect(editor.getHTML()).toBe(
      '<p>One<br>Two</p><ul><li><p><strong>Three</strong></p></li><li><p>Four</p></li></ul><p>Five</p><p>Next</p>'
    );
  });

  it('makes a heading of the line under the cursor only', async () => {
    const capabilities = resolvedField('rich-profile', 'html');
    const { editor } = await renderEditor(
      capabilities,
      '<p>One<br>Two<br>Three</p>'
    );

    act(() => {
      editor.commands.setTextSelection(6);
      editor.commands.splitSelectedLines();
      editor.commands.toggleHeading({ level: 1 });
    });

    expect(editor.getHTML()).toBe('<p>One</p><h1>Two</h1><p>Three</p>');
  });

  it('keeps the lines of a list item together when the list is switched off', async () => {
    const capabilities = resolvedField('rich-profile', 'html');
    const { editor } = await renderEditor(
      capabilities,
      '<ul><li><p>One<br>Two</p></li></ul>'
    );

    act(() => {
      editor.commands.setTextSelection({ from: 4, to: 9 });
      editor.commands.splitSelectedLines();
      editor.commands.toggleBulletList();
    });

    expect(editor.getHTML()).toBe('<p>One<br>Two</p>');
  });

  it('makes a list of a heading and a pasted block selected together', async () => {
    const capabilities = resolvedField('rich-profile', 'html');
    const { editor } = await renderEditor(
      capabilities,
      '<h2>Title</h2><p>One<br>Two</p>'
    );

    act(() => {
      editor.commands.selectAll();
      editor.commands.splitSelectedLines();
      editor.commands.toggleBulletList();
    });

    expect(editor.getHTML()).toBe(
      '<ul><li><p>Title</p></li><li><p>One</p></li><li><p>Two</p></li></ul>'
    );
  });

  it('does not touch the text when asked whether lines can be split', async () => {
    const capabilities = resolvedField('rich-profile', 'html');
    const { editor } = await renderEditor(
      capabilities,
      '<p>One<br>Two</p>'
    );

    expect(editor.can().splitSelectedLines()).toBe(true);
    expect(editor.getHTML()).toBe('<p>One<br>Two</p>');
  });

  it('keeps native structural and link creation enabled for rich profiles', async () => {
    const capabilities = resolvedField('rich-profile', 'html');
    const headingEditor = (await renderEditor(capabilities)).editor;
    act(() => {
      headingEditor.commands.keyboardShortcut('Mod-Alt-1');
    });
    expect(headingEditor.getHTML()).toBe('<h1></h1>');

    const listEditor = (await renderEditor(capabilities)).editor;
    act(() => {
      listEditor.commands.keyboardShortcut('Mod-Shift-8');
    });
    expect(listEditor.getHTML()).toBe('<ul><li><p></p></li></ul>');

    const orderedListEditor = (await renderEditor(capabilities)).editor;
    act(() => {
      orderedListEditor.commands.keyboardShortcut('Mod-Shift-7');
    });
    expect(orderedListEditor.getHTML()).toBe('<ol><li><p></p></li></ol>');

    const italicEditor = (await renderEditor(capabilities, '<p>Text</p>'))
      .editor;
    act(() => {
      italicEditor.commands.setTextSelection({ from: 1, to: 5 });
      italicEditor.commands.keyboardShortcut('Mod-i');
    });
    expect(italicEditor.getHTML()).toBe('<p><em>Text</em></p>');

    const strikeEditor = (await renderEditor(capabilities, '<p>Text</p>'))
      .editor;
    act(() => {
      strikeEditor.commands.setTextSelection({ from: 1, to: 5 });
      strikeEditor.commands.keyboardShortcut('Mod-Shift-s');
    });
    expect(strikeEditor.getHTML()).toBe('<p><s>Text</s></p>');

    const linkEditor = (await renderEditor(capabilities)).editor;
    act(() => {
      linkEditor.commands.insertContent('https://example.com ');
    });
    expect(linkEditor.getHTML()).toContain('<a');
  });

  it.each(['b', 'u', 'i'])(
    'consumes native Mod-%s when the inline mark is unsupported',
    async (key) => {
      const capabilities = resolvedField('unsupported-profile', 'none');
      const { editor } = await renderEditor(capabilities, '<p>Text</p>');
      const event = new KeyboardEvent('keydown', {
        key,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });

      act(() => {
        editor.view.dom.dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(true);
      expect(editor.getHTML()).toBe('<p>Text</p>');
    }
  );

  it.each([
    ['s', true],
    ['7', true],
  ] as const)(
    'consumes native Mod-Shift-%s when the formatting command is unsupported',
    async (key, shiftKey) => {
      const capabilities = resolvedField('unsupported-profile', 'none');
      const { editor } = await renderEditor(capabilities, '<p>Text</p>');
      const event = new KeyboardEvent('keydown', {
        key,
        ctrlKey: true,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });

      act(() => {
        editor.view.dom.dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(true);
      expect(editor.getHTML()).toBe('<p>Text</p>');
    }
  );

  it('does not emit destination diagnostics when no global targets remain', () => {
    render(
      <Editor
        identifier="global"
        comments={true}
        chars={{}}
        selectedIntegration={[]}
        onChange={() => undefined}
        value='<p><a href="https://example.com">Source link</a></p>'
        totalPosts={1}
        dummy={false}
      />
    );

    expect(
      screen.queryByText('Some formatting will be converted to plain text.')
    ).toBeNull();
  });

  it('analyzes a global legacy target from its conservative serialized V2 limit', () => {
    const legacy = {
      integration: {
        id: 'legacy-account',
        identifier: 'legacy-provider',
        name: 'Legacy Provider',
        editor: 'normal',
        stripLinks: false,
        capabilitiesV2: resolvePlatformCapabilityV2({
          identifier: 'legacy-provider',
          settings: {},
          media: [],
          adapter: {
            editor: 'normal',
            maximum: 5,
            stripRawUrls: false,
          },
        }),
      },
      settings: {},
    } as any;

    render(
      <Editor
        identifier="global"
        comments={true}
        chars={{ 'legacy-account': 5 }}
        selectedIntegration={[legacy]}
        onChange={() => undefined}
        value="abcdef"
        totalPosts={1}
        dummy={false}
      />
    );

    expect(screen.getByRole('alert').textContent).toContain(
      'legacy-provider: Body exceeds the 5-UTF-16-code-unit limit.'
    );
  });
});
