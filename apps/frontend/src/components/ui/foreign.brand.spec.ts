import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const sources = [
  'apps/frontend/src',
  'apps/backend/src',
  'apps/orchestrator/src',
  'libraries/helpers/src',
  'libraries/nestjs-libraries/src',
  'libraries/react-shared-libraries/src',
];

/** The name of the upstream project, its hosts and its listings in catalogs. */
const foreign =
  /postiz|gitroom|cidhffagahknaeodkplfbcpfeielnkjl|plugin_asdk_app_6aaaf1a529808191a2a15fde824bb013|plugin\/58737848/i;

/** Names that programs read: renaming them breaks clients or upstream merges. */
const technical = [
  // dictionary keys, pricing flags, utm_source
  /^[a-z0-9]+(_[a-z0-9]+)+$/,
  // deep links of the mobile app, widgets of the MCP server, API headers
  /^postiz:\/\//,
  /^ui:\/\/postiz\//,
  /^x-postiz-/,
  // the agent, its storage, temporary folders
  /^postiz$/,
  /^postiz-(store|media-|encode)$/,
  /^postiz\.heartbeatDetails$/,
  /^postiz:$/,
  // the service name in the metadata of payments
  /^gitroom$/,
  // the name of an installation that is not general, we do not run one
  /^ ?Gitroom( Launches)?$/,
];

/** Files nobody can open on vezdepost.ru: kept as they are for upstream merges. */
const files: Record<string, string> = {
  'libraries/nestjs-libraries/src/chat/mcp.relay.service.ts':
    'Postiz Cloud only, needs MCP_SELF_HOSTED_RELAY',
  'libraries/nestjs-libraries/src/database/prisma/agencies/agencies.service.ts':
    'no controller calls it',
  'libraries/react-shared-libraries/src/helpers/testomonials.tsx':
    'not shown, see branding.spec.mjs',
  'libraries/nestjs-libraries/src/services/stripe.service.ts':
    'placeholder emails of Stripe customers, payment code',
};

/** One text in one file. An entry that matches nothing fails the test. */
const texts: [file: string, text: string, reason: string][] = [
  [
    'apps/frontend/src/components/billing/faq.component.tsx',
    'open-source Postiz project',
    'says what Vezdepost is a fork of',
  ],
  ...[
    "'https://docs.postiz.com'",
    "'https://api.postiz.com'",
    "'https://platform.postiz.com'",
    "'https://mcp.postiz.com'",
    "'Postiz documentation'",
    'Vezdepost is a fork of Postiz and has no documentation of its own yet.',
    'from the Postiz documentation',
    'otherwise your key goes to the Postiz server',
  ].map((text): [string, string, string] => [
    'apps/frontend/src/components/public-api/postiz.docs.tsx',
    text,
    'the upstream documentation under its own name, until we have ours',
  ]),
  ...[
    'https://claude.ai/directory/postiz',
    'plugin_asdk_app_6aaaf1a529808191a2a15fde824bb013',
    'https://cursor.com/marketplace/postiz',
    'plugin/58737848',
  ].map((text): [string, string, string] => [
    'apps/frontend/src/components/public-api/public.component.tsx',
    text,
    'never shown: officialConnectorsAvailable is false, checked below',
  ]),
  [
    'apps/frontend/src/components/layout/chrome.extension.component.tsx',
    'chromewebstore.google.com/detail/postiz/cidhffagahknaeodkplfbcpfeielnkjl',
    'the Postiz extension, waits for a decision (WOK-1192)',
  ],
  [
    'apps/frontend/src/components/launches/add.provider.component.tsx',
    'chromewebstore.google.com/detail/postiz/cidhffagahknaeodkplfbcpfeielnkjl',
    'the Postiz extension, waits for a decision (WOK-1192)',
  ],
  [
    'apps/frontend/src/components/oauth/self.hosted.component.tsx',
    'https://postiz.example.com',
    'Postiz Cloud only, needs MCP_SELF_HOSTED_RELAY',
  ],
  ...['clipping', 'upload'].map((widget): [string, string, string] => [
    `libraries/nestjs-libraries/src/chat/ui/${widget}.widget.ts`,
    `postiz-${widget}`,
    'application id of the widget, next to its ui://postiz/ address',
  ]),
  [
    'apps/orchestrator/src/workflows/digest.email.workflow.ts',
    '[Postiz] Your latest notifications',
    'finishes the digests it has started, a workflow is never edited',
  ],
  [
    'libraries/nestjs-libraries/src/database/prisma/organizations/organization.repository.ts',
    '@postiz.com',
    'placeholder email of an enterprise account, access code',
  ],
  [
    'libraries/nestjs-libraries/src/sentry/initialize.sentry.ts',
    'Postiz ',
    'application name in Sentry, for developers',
  ],
  [
    'libraries/react-shared-libraries/src/sentry/initialize.sentry.next.basic.ts',
    'Postiz Frontend',
    'application name in Sentry, for developers',
  ],
];

const filesIn = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return filesIn(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.spec\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });

/** Every text of a file except comments and the paths of its imports. */
const textsOf = (path: string, source: string) => {
  const found: { line: number; text: string }[] = [];
  const file = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const visit = (node: ts.Node) => {
    if (
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isImportTypeNode(node) ||
      (ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword)
    ) {
      return;
    }
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      // quotes mark a whole literal, so an entry can ask for an exact text
      const text = ts.isStringLiteral(node) ? `'${node.text}'` : node.text;
      found.push({ line, text });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
};

describe('the brand of the upstream project', { timeout: 30_000 }, () => {
  it('is not in the texts people can see', () => {
    const unusedFiles = new Set(Object.keys(files));
    const unusedTexts = new Set(texts);
    const offenders: string[] = [];

    for (const path of sources.flatMap((dir) => filesIn(join(root, dir)))) {
      const source = readFileSync(path, 'utf8');
      if (!foreign.test(source)) {
        continue;
      }
      const name = relative(root, path);
      for (const { line, text } of textsOf(path, source)) {
        if (!foreign.test(text)) {
          continue;
        }
        const bare = text.replace(/^'|'$/g, '');
        if (technical.some((pattern) => pattern.test(bare))) {
          continue;
        }
        if (files[name]) {
          unusedFiles.delete(name);
          continue;
        }
        // what is left without the allowed parts must be clean
        const rest = texts
          .filter((entry) => entry[0] === name && text.includes(entry[1]))
          .reduce((left, entry) => {
            unusedTexts.delete(entry);
            return left.split(entry[1]).join('');
          }, text.replace(/\bPOSTIZ_[A-Z_]+/g, ''));
        if (!foreign.test(rest)) {
          continue;
        }
        offenders.push(`${name}:${line} ${text.trim().slice(0, 90)}`);
      }
    }

    expect(offenders, 'write Vezdepost or explain it in this file').toEqual([]);
    expect([...unusedFiles, ...unusedTexts], 'remove what is not used').toEqual(
      []
    );
  });

  it('does not come back with the connectors of the assistants', () => {
    expect(
      readFileSync(
        join(
          root,
          'apps/frontend/src/components/public-api/public.component.tsx'
        ),
        'utf8'
      )
    ).toContain('export const officialConnectorsAvailable = false;');
  });
});
