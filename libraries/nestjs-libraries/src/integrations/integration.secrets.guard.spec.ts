import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// A provider call that gets a stored row compiles when it goes through an index
// or a plain string (`provider[name](row.token)`), and the platform receives a
// sealed value. New code, often from an upstream merge, has to use
// AuthService.openIntegration or be added here on purpose.
const ROOTS = [
  'apps/backend/src',
  'apps/orchestrator/src',
  'apps/commands/src',
  'libraries/nestjs-libraries/src',
];
// Providers get an opened channel, they read its fields directly
const PROVIDERS = 'libraries/nestjs-libraries/src/integrations/social/';
const FIELDS = 'token|refreshToken|customInstanceDetails';

// Any variable name counts. Not a read: an assignment, a call, a module name
const READ = new RegExp(
  `\\b(?!this\\b|opened\\b)\\w+[!?]*\\.(?:${FIELDS})\\b(?!\\s*(?:=[^=]|\\()|['.])`,
  'g'
);
const DESTRUCTURED = new RegExp(
  `\\{[^{}]*\\b(?:${FIELDS})\\b[^{}]*\\}\\s*=\\s*(?!\\s*AuthService\\.openIntegration)[\\w.]*integration\\w*\\s*[;,]`,
  'gi'
);
const CALL_BY_NAME = /\w+(?:\?\.)?\[[^\]'"`\d]+\](?:\?\.)?\(/g;

const find = (source: string, pattern: RegExp) => source.match(pattern) || [];

const sources = ROOTS.flatMap((root) =>
  (readdirSync(join(process.cwd(), root), { recursive: true }) as string[]).map(
    (file) => `${root}/${file}`
  )
).filter(
  (file) =>
    file.endsWith('.ts') &&
    !file.endsWith('.spec.ts') &&
    !file.startsWith(PROVIDERS)
);

const findAll = (pattern: RegExp) =>
  Object.fromEntries(
    sources
      .map((file) => [
        file,
        find(readFileSync(join(process.cwd(), file), 'utf8'), pattern),
      ])
      .filter(([, found]) => found.length)
  );

describe('stored channel credentials', () => {
  it('the patterns find what they have to find', () => {
    expect(find('call(post.integration.token)', READ)).toHaveLength(1);
    expect(find('getIntegration!.refreshToken', READ)).toHaveLength(1);
    expect(find('send(channel.token)', READ)).toHaveLength(1);
    expect(find('send(opened.token)', READ)).toHaveLength(0);
    expect(find('getIntegration.token = accessToken;', READ)).toHaveLength(0);
    expect(
      find('AuthService.openIntegration(integration).token', READ)
    ).toHaveLength(0);
    expect(
      find('const {\n token,\n} = integration;', DESTRUCTURED)
    ).toHaveLength(1);
    expect(
      find(
        'const { token } = AuthService.openIntegration(integration);',
        DESTRUCTURED
      )
    ).toHaveLength(0);
    expect(
      find('await provider?.[plug.name]?.(row)', CALL_BY_NAME)
    ).toHaveLength(1);
  });

  it('are read only where the row itself is rewritten', () => {
    expect(findAll(READ)).toEqual({
      // deleteIntegrationsForAccount
      'libraries/nestjs-libraries/src/database/prisma/integrations/integration.repository.ts':
        [
          // assertOpened
          'params.token',
          'params.refreshToken',
          'params.customInstanceDetails',
          'integration.token',
          'integration.refreshToken',
          'integration.refreshToken',
          'integration.customInstanceDetails',
          'integration.customInstanceDetails',
        ],
      // the condition of the write
      'libraries/nestjs-libraries/src/database/prisma/integrations/integration.secrets.repository.ts':
        ['row.token', 'row.refreshToken', 'row.customInstanceDetails'],
      // fresh answers of a provider, not a stored row
      'apps/backend/src/api/routes/no.auth.integrations.controller.ts': [
        'auth.refreshToken',
      ],
      'libraries/nestjs-libraries/src/integrations/refresh.integration.service.ts':
        ['refresh.refreshToken'],
      // the token of a password reset
      'apps/backend/src/services/auth/auth.service.ts': ['body.token'],
    });
    expect(findAll(DESTRUCTURED)).toEqual({});
  });

  it(
    'a provider call with a stored row does not compile',
    { timeout: 60_000 },
    () => {
      const file = join(process.cwd(), 'libraries/call.example.ts');
      const { options } = ts.convertCompilerOptionsFromJson(
        ts.readConfigFile(
          join(process.cwd(), 'tsconfig.base.json'),
          ts.sys.readFile
        ).config.compilerOptions,
        process.cwd()
      );
      const host = ts.createCompilerHost(options);
      const errors = (argument: string) => {
        const source = `
        import type { Integration } from '@prisma/client';
        import type { OpenedIntegration, SocialProvider } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
        declare const provider: SocialProvider;
        declare const stored: Integration;
        declare const opened: OpenedIntegration;
        provider.post('id', 'token', [], ${argument});
      `;
        const program = ts.createProgram(
          [file],
          { ...options, noEmit: true, skipLibCheck: true },
          {
            ...host,
            fileExists: (name) => name === file || host.fileExists(name),
            readFile: (name) => (name === file ? source : host.readFile(name)),
            getSourceFile: (name, version) =>
              name === file
                ? ts.createSourceFile(name, source, version)
                : host.getSourceFile(name, version),
          }
        );
        return program
          .getSemanticDiagnostics(program.getSourceFile(file))
          .map(({ code }) => code);
      };

      expect(errors('opened')).toEqual([]);
      expect(errors('stored')).toEqual([2345]);
    }
  );

  it('are opened before every call by name', () => {
    // The arguments of these are checked by integration.secrets.reads.spec.ts
    expect(findAll(CALL_BY_NAME)).toEqual({
      'apps/backend/src/api/routes/integrations.controller.ts': [
        'integrationProvider[body.name](',
      ],
      'apps/backend/src/public-api/routes/v1/public.integrations.controller.ts':
        ['integrationProvider[body.methodName]('],
      'libraries/nestjs-libraries/src/chat/tools/integration.trigger.tool.ts': [
        'integrationProvider[inputData.methodName](',
      ],
      'libraries/nestjs-libraries/src/database/prisma/integrations/integration.service.ts':
        [
          'getSocialIntegration?.[getAllInternalPlugs.methodName]?.(',
          'integration[getPlugById.plugFunction](',
        ],
      // the token the provider has just returned
      'apps/backend/src/api/routes/no.auth.integrations.controller.ts': [
        'integrationProvider[fetchMethod](',
      ],
      // not a channel
      'apps/backend/src/api/routes/third-party.controller.ts': [
        'instance?.[functionName](',
      ],
      'libraries/nestjs-libraries/src/upload/local.media.processor.child.ts': [
        'processor[method](',
      ],
    });
  });
});
