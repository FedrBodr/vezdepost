import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../../../..');
const sources = [
  'apps/frontend/src',
  'apps/extension/src',
  'libraries/react-shared-libraries/src',
  'libraries/helpers/src',
];

/**
 * Calls of t() whose key is built while the app runs. A new one fails the test
 * until it is listed here. `keys` are the keys such a call can ask for when
 * they are written nowhere else; an empty list means that the key comes from an
 * object with its own fallback (checked below), from a prop or from the server.
 */
const dynamicCalls: Record<string, string[]> = {
  // { key, defaultValue } of the list above the call
  'billing/first.billing.component.tsx: feature.key': [],
  // custom fields of a channel, described by its provider on the server
  "launches/add.provider.component.tsx: item.validationMessageTranslationKey || item.validationMessage || 'field_is_invalid'":
    ['field_is_invalid'],
  'launches/add.provider.component.tsx: variable.placeholderTranslationKey || variable.placeholder!':
    [],
  'launches/custom-fields-instructions.tsx: value': [],
  // error texts of the server, the text itself is the key
  "launches/add.provider.component.tsx: message || 'could_not_connect_to_platform'":
    ['could_not_connect_to_platform'],
  'launches/continue.integration.tsx: message': [],
  'launches/post-publishing-error.ts: GENERIC_PUBLICATION_ERROR': [
    'An error occurred while publishing this post',
  ],
  'launches/post-publishing-error.ts: message': [],
  // { key, fallback } of the lists in the same files
  'mobile/mobile.queue.screen.tsx: label.key': [],
  'mobile/mobile.tab.bar.tsx: tab.key': [],
  "new-launch/add.post.button.tsx: ...(props.postComment === PostComment.ALL ? ['add_comment_or_post', 'Add comment or post'] : props.postComment === PostComment.POST ? ['add_post', 'Add post'] : ['add_comment', 'Add comment'])":
    ['add_comment_or_post', 'add_post', 'add_comment'],
  'new-launch/manage.modal.tsx: item.errors': [],
  // { titleKey, titleDefault } and { key, text } of each channel
  'new-launch/providers/continue-provider/with-continue-provider.tsx: msg.key':
    [],
  'new-launch/providers/continue-provider/with-continue-provider.tsx: titleKey':
    [],
  // label_* and top_title_* are made of the English label itself
  "launches/helpers/top.title.component.tsx: `top_title_${title .toLowerCase() .replace(/\\s+/g, '_') .replace(/[^\\w]/g, '')}`":
    [],
  'ui/translated-label.tsx: key': [],
  'translation/translated-label.tsx: key': [],
};

/** Objects and JSX props that carry a key next to its fallback. */
const pairs: [string, string[]][] = [
  ['key', ['fallback', 'defaultValue', 'text']],
  ['titleKey', ['titleDefault']],
  ['translationKey', ['label']],
];

/** Form fields that make the key out of the English label on their own. */
const labelled =
  /^(Input|Textarea|Select|CustomSelect|ColorPicker|MultiSelect|Canonical)$/;
const labelKey = (prefix: string, label: string) =>
  `${prefix}_${label.toLowerCase().replace(/\s+/g, '_').replace(/[^\w]/g, '')}`;

type Use = { place: string; key: string; fallback: string; values: string };

const filesIn = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : filesIn(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.spec\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });

/** Texts a key can take: a literal, or both sides of `a ? 'x' : 'y'`. */
const literals = (node?: ts.Node): string[] => {
  if (!node) {
    return [];
  }
  if (ts.isStringLiteralLike(node)) {
    return [node.text];
  }
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) {
    return literals(node.expression);
  }
  if (ts.isConditionalExpression(node)) {
    const sides = [literals(node.whenTrue), literals(node.whenFalse)];
    return sides.every((side) => side.length) ? sides.flat() : [];
  }
  return [];
};

const collect = () => {
  const uses: Use[] = [];
  const dynamic = new Set<string>();

  for (const path of sources.flatMap((source) => filesIn(join(root, source)))) {
    const text = readFileSync(path, 'utf8');
    if (!/\bt\(|Key\b|\bkey:/.test(text)) {
      continue;
    }
    const file = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      true,
      path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const add = (
      node: ts.Node,
      keys: string[],
      fallback?: ts.Node,
      values = ''
    ) => {
      const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      for (const key of keys) {
        uses.push({
          place: `${relative(root, path)}:${line}`,
          key,
          fallback: fallback?.getText() || '',
          values,
        });
      }
    };
    const addPairs = (
      node: ts.Node,
      value: (name: string) => ts.Node | undefined
    ) => {
      for (const [keyName, fallbackNames] of pairs) {
        const fallback = fallbackNames.map(value).find(Boolean);
        // an empty one is not a text: useLocalStorage({ key, defaultValue: '' })
        if (fallback && fallback.getText() !== "''") {
          add(node, literals(value(keyName)), fallback);
        }
      }
    };

    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        /^(t|i18next\.t)$/.test(node.expression.getText())
      ) {
        const [key, fallback] = node.arguments;
        const keys = literals(key);
        if (keys.length) {
          // the {{name}} of the fallback itself does not pass anything
          const values = node.arguments
            .slice(1)
            .filter((value) => !literals(value).length)
            .map((value) => value.getText().replace(/{{[^}]*}}/g, ''));
          add(node, keys, fallback, values.join());
        } else {
          const name = relative(root, path)
            .replace('apps/frontend/src/components/', '')
            .replace('libraries/react-shared-libraries/src/', '');
          dynamic.add(`${name}: ${key.getText().replace(/\s+/g, ' ')}`);
          // the fallback is ours even when the key is not
          add(node, [''], fallback);
        }
      }
      if (ts.isObjectLiteralExpression(node)) {
        addPairs(
          node,
          (name) =>
            node.properties
              .filter(ts.isPropertyAssignment)
              .find((property) => property.name.getText() === name)?.initializer
        );
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const attribute = (name: string) =>
          node.attributes.properties
            .filter(ts.isJsxAttribute)
            .find((property) => property.name.getText() === name)?.initializer;
        addPairs(node, attribute);
        const tag = node.tagName.getText();
        if (labelled.test(tag) && !attribute('translationKey')) {
          const label = attribute('label');
          const keys = literals(label).filter(Boolean);
          add(
            node,
            keys.map((text) => labelKey('label', text)),
            label
          );
        }
        if (tag === 'TopTitle') {
          const title = attribute('title');
          const keys = literals(title).filter(Boolean);
          add(
            node,
            keys.map((text) => labelKey('top_title', text)),
            title
          );
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  return { uses, dynamic: [...dynamic].sort() };
};

const catalogue = (language: string): Record<string, string> =>
  JSON.parse(
    readFileSync(
      join(__dirname, 'locales', language, 'translation.json'),
      'utf8'
    )
  );

const variables = (text = '') =>
  [...new Set([...text.matchAll(/{{-?\s*([\w.]+)/g)].map(([, name]) => name))]
    .sort()
    .join();

describe('translation completeness', () => {
  const { uses, dynamic } = collect();
  const en = catalogue('en');
  const ru = catalogue('ru');

  it('finds the calls of t()', () => {
    expect(uses.length).toBeGreaterThan(1000);
  });

  it('lists every key built while the app runs', () => {
    expect(dynamic).toEqual(Object.keys(dynamicCalls).sort());
  });

  it.each([
    ['en', en],
    ['ru', ru],
  ])('has every key of the code in %s', (_language, texts) => {
    const missing = uses
      .filter(({ key }) => key && !texts[key])
      .map(({ key, place }) => `${key} (${place})`);
    const missingDynamic = Object.values(dynamicCalls)
      .flat()
      .filter((key) => !texts[key]);
    expect([...missing, ...missingDynamic]).toEqual([]);
  });

  it('keeps every fallback free of Cyrillic', () => {
    expect(
      uses
        .filter(({ fallback }) => /[а-яё]/i.test(fallback))
        .map(({ place, fallback }) => `${place} ${fallback}`)
    ).toEqual([]);
  });

  it('keeps the English texts free of Cyrillic', () => {
    expect(
      Object.entries(en).filter(([, text]) => /[а-яё]/i.test(text))
    ).toEqual([]);
  });

  it('has the same keys and variables in en and ru', () => {
    expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort());
    expect(
      Object.keys(en).filter((key) => variables(en[key]) !== variables(ru[key]))
    ).toEqual([]);
  });

  it('passes every variable of a text to t()', () => {
    const missing = uses.flatMap(({ key, place, values }) =>
      variables(en[key])
        .split(',')
        .filter((name) => name && !new RegExp(`\\b${name}\\b`).test(values))
        .map((name) => `${key}.${name} (${place})`)
    );
    expect(missing).toEqual([]);
  });

  it('writes no value straight into a fallback, the texts would lose it', () => {
    expect(
      uses
        .filter(
          ({ key, fallback }) =>
            // the product name is part of the texts
            fallback.replace(/\${\s*isGeneral[^}]*}/g, '').includes('${') &&
            !variables(en[key])
        )
        .map(({ place }) => place)
    ).toEqual([]);
  });
});
