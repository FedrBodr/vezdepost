import { Extension, JSONContent } from '@tiptap/core';
import { Fragment, Slice } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';

interface PlainTextPasteOptions {
  applyPasteRules: boolean;
}

// A single line break stays a break inside the paragraph, a blank line starts
// a new paragraph - the way the text looked where it was copied from. Every
// blank line after the first one is kept as an empty paragraph.
export const plainTextToParagraphs = (text: string): JSONContent[] => {
  const blocks: string[][] = [];
  let open = false;

  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) {
      if (!open) {
        blocks.push([]);
      }
      open = false;
      continue;
    }
    if (open) {
      blocks[blocks.length - 1].push(line);
    } else {
      blocks.push([line]);
    }
    open = true;
  }

  return blocks.map((lines) => ({
    type: 'paragraph',
    ...(lines.length
      ? {
          content: lines.flatMap((line, index) => [
            ...(index ? [{ type: 'hardBreak' }] : []),
            { type: 'text', text: line },
          ]),
        }
      : {}),
  }));
};

export const PlainTextPasteExtension = Extension.create<PlainTextPasteOptions>({
  name: 'plainTextPaste',

  addOptions() {
    return {
      applyPasteRules: false,
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          clipboardTextParser: (text) =>
            new Slice(
              Fragment.fromArray(
                plainTextToParagraphs(text).map((node) =>
                  this.editor.schema.nodeFromJSON(node)
                )
              ),
              0,
              0
            ),
          handlePaste: (_view, event) => {
            const clipboard = event.clipboardData;
            if (!clipboard) {
              return false;
            }

            const hasFiles = Array.from(clipboard.items).some(
              (item) => item.kind === 'file'
            );
            const html = clipboard.getData('text/html');
            const text = clipboard.getData('text/plain');

            if (hasFiles || html || !text || this.options.applyPasteRules) {
              return false;
            }

            return this.editor.commands.insertContent(
              plainTextToParagraphs(text)
            );
          },
        },
      }),
    ];
  },
});
