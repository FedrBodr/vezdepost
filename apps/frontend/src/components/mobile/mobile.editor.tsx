'use client';

import React, {
  FC,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import clsx from 'clsx';
import { useEditor, EditorContent, type Editor } from '@tiptap/react';
import { generateHTML, type Extensions } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Text from '@tiptap/extension-text';
import Paragraph from '@tiptap/extension-paragraph';
import HardBreak from '@tiptap/extension-hard-break';
import { History } from '@tiptap/extension-history';
import { Placeholder } from '@tiptap/extensions';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useKeyboardInset } from '@gitroom/frontend/components/mobile/use.keyboard.inset';
import {
  PlainTextPasteExtension,
  plainTextToParagraphs,
} from '@gitroom/frontend/components/new-launch/plain-text-paste.extension';
import {
  createCanonicalEditorExtensions,
  getEditorCreationPolicy,
  type SemanticEditorCapability,
} from '@gitroom/frontend/components/new-launch/platform.editor.extensions';

/**
 * The phone panel: bold, italic, link, bulleted and numbered lists. Underline,
 * strike and headings stay off (their commands are rejected), so the phone can
 * only produce markup the desktop editor produces for the same input.
 */
export const MOBILE_EDITOR_CAPABILITY: SemanticEditorCapability = {
  formatting: {
    bold: 'native',
    italic: 'native',
    links: 'native',
    lists: 'native',
    orderedLists: 'native',
    underline: 'plain',
    strike: 'plain',
    headings: 'plain',
  },
};

/**
 * The same building blocks, in the same order, as the desktop editor
 * (new-launch/editor.tsx) minus what a phone post has no use for (mentions):
 * one text model, so a phone post opens in the desktop editor unchanged.
 */
const mobilePolicy = getEditorCreationPolicy(MOBILE_EDITOR_CAPABILITY);

export const createMobileEditorExtensions = (
  placeholder: string | (() => string) = ''
): Extensions => [
  Document,
  Paragraph,
  Text,
  HardBreak,
  PlainTextPasteExtension.configure({
    applyPasteRules:
      mobilePolicy.bold ||
      mobilePolicy.italic ||
      mobilePolicy.strike ||
      mobilePolicy.link,
  }),
  ...createCanonicalEditorExtensions(MOBILE_EDITOR_CAPABILITY),
  Placeholder.configure({
    placeholder,
    emptyEditorClass: 'is-editor-empty',
  }),
  History.configure({ depth: 100, newGroupDelay: 100 }),
];

/**
 * Shared plain text (Web Share Target) as editor HTML, split into paragraphs
 * exactly like a plain-text paste into the desktop editor.
 */
export const textToEditorHtml = (text: string) =>
  text.trim()
    ? generateHTML(
        { type: 'doc', content: plainTextToParagraphs(text) },
        createMobileEditorExtensions()
      )
    : '';

/** What the screen keeps: editor HTML ('' when empty) and its plain text. */
export const editorValue = (editor: Editor) => ({
  html: editor.isEmpty ? '' : editor.getHTML(),
  // Nested blocks (list > item > paragraph) each add a separator; one line
  // break per line is enough for the plain-text fallback.
  text: editor.getText({ blockSeparator: '\n' }).replace(/\n+/g, '\n'),
});

// A phone on its side: with the panel there would be no room for the text.
const MIN_HEIGHT_FOR_PANEL = 300;

const withoutScheme = (url: string) =>
  url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/** http(s) with a domain zone: "abc", "localhost" and "a@b.ru" are not sites. */
const isSiteAddress = (url: string) => {
  try {
    const { protocol, hostname, username } = new URL(url);
    return (
      /^https?:$/.test(protocol) &&
      !username &&
      /\.([a-z]{2,}|xn--[a-z0-9-]+)\.?$/.test(hostname)
    );
  } catch {
    return false;
  }
};

const PanelButton: FC<{
  label: string;
  active?: boolean;
  onPress: () => void;
  children: React.ReactNode;
}> = ({ label, active, onPress, children }) => (
  <button
    type="button"
    aria-label={label}
    aria-pressed={active}
    // Keep the editor focused and the selection intact while tapping.
    onPointerDown={(event) => event.preventDefault()}
    onMouseDown={(event) => event.preventDefault()}
    onClick={onPress}
    className={clsx(
      'min-w-[44px] h-[44px] px-[10px] rounded-[10px] text-[16px] flex items-center justify-center',
      active
        ? 'bg-boxFocused text-textItemFocused'
        : 'bg-newBgColorInner text-newTextColor'
    )}
  >
    {children}
  </button>
);

const LinkSheet: FC<{
  initial: string;
  canRemove: boolean;
  invalid: boolean;
  onDone: (url: string) => void;
  onRemove: () => void;
  onCancel: () => void;
}> = ({ initial, canRemove, invalid, onDone, onRemove, onCancel }) => {
  const t = useT();
  const [url, setUrl] = useState(initial);
  return (
    <form
      noValidate
      className="flex flex-col gap-[8px] p-[12px] rounded-[12px] bg-newBgColorInner"
      onSubmit={(event) => {
        event.preventDefault();
        onDone(url.trim());
      }}
    >
      <input
        autoFocus
        // Not "url" or "text": Chrome on Android shows its passwords, cards and
        // addresses bar above the keyboard for both, even with autofill off.
        type="search"
        name="post-link"
        autoComplete="off"
        inputMode="url"
        enterKeyHint="done"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        aria-invalid={invalid}
        value={url}
        onChange={(event) => setUrl(event.target.value)}
        placeholder="https://"
        aria-label={t('mobile_editor_link_address', 'Link address')}
        className="h-[44px] rounded-[10px] bg-newBgColor px-[12px] text-[16px] text-newTextColor outline-none [&::-webkit-search-cancel-button]:hidden"
      />
      {invalid && (
        <div role="alert" className="text-[13px] text-amber-400">
          {t(
            'mobile_editor_link_invalid',
            'Enter a website address, for example vezdepost.ru'
          )}
        </div>
      )}
      <div className="flex gap-[8px]">
        <button
          type="submit"
          className="flex-1 h-[44px] rounded-[10px] bg-btnPrimary text-btnText text-[14px] font-[600]"
        >
          {t('mobile_editor_link_done', 'Done')}
        </button>
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="flex-1 h-[44px] rounded-[10px] bg-btnSimple text-amber-400 text-[14px] font-[600]"
          >
            {t('mobile_editor_link_remove', 'Remove link')}
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 h-[44px] rounded-[10px] bg-btnSimple text-btnText text-[14px] font-[600]"
        >
          {t('mobile_editor_link_cancel', 'Cancel')}
        </button>
      </div>
    </form>
  );
};

/**
 * Phone editor for the quick post. Controlled by `html`: an outside change
 * (reset after sending, shared text) replaces the content; typing reports
 * both the HTML and its plain text.
 */
export const MobileEditor: FC<{
  html: string;
  onChange: (value: { html: string; text: string }) => void;
  /** Height of what already sits on the keyboard; the panel goes above it. */
  dockOffset?: number;
  /** The address of a link is being typed: it is not in the text yet. */
  onLinkSheet?: (open: boolean) => void;
}> = ({ html, onChange, dockOffset = 0, onLinkSheet }) => {
  const t = useT();
  const inset = useKeyboardInset();
  const [focused, setFocused] = useState(false);
  const [linkRange, setLinkRange] = useState<{
    from: number;
    to: number;
    href: string;
  } | null>(null);
  const [linkInvalid, setLinkInvalid] = useState(false);

  const placeholder = t('mobile_text_placeholder', 'Post text');
  // Read on every draw: the language can change while the editor is open.
  const placeholderText = useRef(placeholder);
  useLayoutEffect(() => {
    placeholderText.current = placeholder;
  }, [placeholder]);
  const extensions = useMemo(
    () => createMobileEditorExtensions(() => placeholderText.current),
    []
  );
  // The editor reads it on every scroll to the line being typed.
  const scrollRoom = useRef({ top: 5, right: 5, bottom: 5, left: 5 });
  const editor = useEditor({
    extensions,
    content: html,
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    editorProps: {
      scrollThreshold: scrollRoom.current,
      scrollMargin: scrollRoom.current,
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': t('mobile_text_placeholder', 'Post text'),
        class:
          'min-h-[120px] w-full rounded-[12px] bg-newBgColorInner p-[12px] text-[16px] text-newTextColor outline-none',
      },
    },
    onUpdate: ({ editor: current, transaction }) => {
      // The text can change under the open address field.
      setLinkRange((range) => {
        if (!range) {
          return range;
        }
        const from = transaction.mapping.map(range.from, 1);
        const to = transaction.mapping.map(range.to, -1);
        return { ...range, from, to: Math.max(from, to) };
      });
      onChange(editorValue(current));
    },
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
  });

  useEffect(() => {
    if (editor && html !== editorValue(editor).html) {
      editor.commands.setContent(html, { emitUpdate: false });
      // Another text: there is nothing left to put the link on.
      setLinkRange(null);
    }
  }, [editor, html]);

  const openLink = useCallback(() => {
    if (!editor) {
      return;
    }
    editor.commands.extendMarkRange('link');
    const { from, to } = editor.state.selection;
    setLinkInvalid(false);
    setLinkRange({ from, to, href: editor.getAttributes('link').href || '' });
  }, [editor]);

  const applyLink = useCallback(
    (typed: string) => {
      if (!editor || !linkRange) {
        return;
      }
      // A bare domain ("vk.com") gets https://: the server keeps only
      // http(s) links, so a scheme-less href would be dropped on save.
      // "vezdepost.ru:8080" is a host with a port, not a scheme.
      const hasScheme =
        /^[a-z][a-z0-9+.-]*:/i.test(typed) &&
        !/^[a-z0-9-]+(\.[a-z0-9-]+)+:\d{1,5}([/?#]|$)/i.test(typed);
      const url = typed && !hasScheme ? `https://${typed}` : typed;
      // The address goes through the desktop link rules (setLink's
      // isAllowedUri) before anything is inserted; a rejected one keeps the
      // sheet open instead of leaving an empty or unsafe link behind.
      if (
        url &&
        (!isSiteAddress(url) ||
          !editor
            .can()
            .chain()
            .setTextSelection(linkRange)
            .setLink({ href: url })
            .run())
      ) {
        setLinkInvalid(true);
        return;
      }
      const { from, to, href } = linkRange;
      const text = editor.state.doc.textBetween(from, to);
      // A link that shows its own address must not show the old one.
      const showsAddress =
        !!href &&
        href !== url &&
        withoutScheme(text) === withoutScheme(href);
      const marks = showsAddress
        ? (editor.state.doc.nodeAt(from)?.marks || [])
            .filter(({ type }) => type.name !== 'link')
            .map((mark) => mark.toJSON())
        : [];
      const chain = editor.chain().focus().setTextSelection(linkRange);
      if (!url) {
        chain.unsetLink().run();
      } else if (from === to || showsAddress) {
        chain
          .insertContent({
            type: 'text',
            text: url,
            marks: [...marks, { type: 'link', attrs: { href: url } }],
          })
          .run();
      } else {
        chain.setLink({ href: url }).run();
      }
      setLinkRange(null);
    },
    [editor, linkRange]
  );

  const removeLink = useCallback(() => {
    if (editor && linkRange) {
      editor.chain().focus().setTextSelection(linkRange).unsetLink().run();
    }
    setLinkRange(null);
  }, [editor, linkRange]);

  // Lists are made per line, like the desktop toolbar does.
  const toggleList = useCallback(
    (ordered: boolean) => {
      if (!editor) {
        return;
      }
      editor.commands.splitSelectedLines();
      if (ordered) {
        editor.chain().focus().toggleOrderedList().run();
      } else {
        editor.chain().focus().toggleBulletList().run();
      }
    },
    [editor]
  );

  // The address field takes the focus from the text but stays in its place.
  const linkOpen = !!linkRange;
  const visible = inset === null ? 0 : window.visualViewport!.height;
  const docked =
    inset !== null &&
    (linkOpen || (focused && visible >= MIN_HEIGHT_FOR_PANEL));

  const dock = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The line being typed stays above everything that sits on the keyboard,
    // but never leaves through the top when there is no room for both.
    const covered = dockOffset + (docked ? dock.current?.offsetHeight || 0 : 0);
    scrollRoom.current.bottom =
      inset === null
        ? covered + 5
        : Math.min(covered + 5, Math.max(visible - 50, 5));
    if (docked) {
      editor?.commands.scrollIntoView();
    }
  }, [docked, dockOffset, editor, inset, linkInvalid, linkOpen, visible]);

  useEffect(() => {
    onLinkSheet?.(linkOpen);
  }, [linkOpen, onLinkSheet]);

  return (
    <div className="flex flex-col gap-[8px]">
      <EditorContent editor={editor} />
      <div
        ref={dock}
        className={clsx(
          'flex flex-col gap-[8px]',
          docked &&
            'fixed start-0 end-0 z-[50] bg-newBgColor px-[16px] py-[8px] border-t border-newBgLineColor'
        )}
        style={docked ? { bottom: inset + dockOffset } : undefined}
      >
        {linkRange ? (
          <LinkSheet
            initial={linkRange.href}
            canRemove={!!linkRange.href}
            invalid={linkInvalid}
            onDone={applyLink}
            onRemove={removeLink}
            onCancel={() => {
              editor?.commands.focus();
              setLinkRange(null);
            }}
          />
        ) : (
          <div
            role="toolbar"
            aria-label={t('mobile_editor_toolbar', 'Text formatting')}
            className="flex gap-[8px]"
          >
            <PanelButton
              label={t('mobile_editor_bold', 'Bold')}
              active={editor?.isActive('bold')}
              onPress={() => editor?.chain().focus().toggleBold().run()}
            >
              <span className="font-[700]">
                {t('mobile_editor_bold_letter', 'B')}
              </span>
            </PanelButton>
            <PanelButton
              label={t('mobile_editor_italic', 'Italic')}
              active={editor?.isActive('italic')}
              onPress={() => editor?.chain().focus().toggleItalic().run()}
            >
              <span className="italic font-serif">
                {t('mobile_editor_italic_letter', 'I')}
              </span>
            </PanelButton>
            <PanelButton
              label={t('mobile_editor_link', 'Link')}
              active={editor?.isActive('link')}
              onPress={openLink}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M6.6668 8.66599C6.9531 9.04875 7.31837 9.36545 7.73783 9.59462C8.1573 9.82379 8.62114 9.96007 9.0979 9.99422C9.57466 10.0284 10.0532 9.95957 10.501 9.79251C10.9489 9.62546 11.3555 9.36404 11.6935 9.02599L13.6935 7.02599C14.3007 6.39732 14.6366 5.55531 14.629 4.68132C14.6215 3.80733 14.2709 2.97129 13.6529 2.35326C13.0348 1.73524 12.1988 1.38467 11.3248 1.37708C10.4508 1.36948 9.60881 1.70547 8.98013 2.31266L7.83347 3.45266M9.33347 7.33266C9.04716 6.94991 8.68189 6.6332 8.26243 6.40403C7.84297 6.17486 7.37913 6.03858 6.90237 6.00444C6.4256 5.97029 5.94708 6.03908 5.49924 6.20614C5.0514 6.3732 4.64472 6.63461 4.3068 6.97266L2.3068 8.97266C1.69961 9.60133 1.36363 10.4433 1.37122 11.3173C1.37881 12.1913 1.72938 13.0274 2.3474 13.6454C2.96543 14.2634 3.80147 14.614 4.67546 14.6216C5.54945 14.6292 6.39146 14.2932 7.02013 13.686L8.16013 12.546"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </PanelButton>
            <PanelButton
              label={t('mobile_editor_bullets', 'List')}
              active={editor?.isActive('bulletList')}
              onPress={() => toggleList(false)}
            >
              •
            </PanelButton>
            <PanelButton
              label={t('mobile_editor_numbers', 'Numbered list')}
              active={editor?.isActive('orderedList')}
              onPress={() => toggleList(true)}
            >
              1.
            </PanelButton>
          </div>
        )}
      </div>
    </div>
  );
};
