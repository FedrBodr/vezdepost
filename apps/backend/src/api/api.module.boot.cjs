// Started by api.module.spec.ts: puts the real ApiModule together and asks for an
// upload. Vitest cannot do it, it drops the types that Nest reads the constructors
// by, so the sources are compiled here as `nest build` does it. What needs the
// database or Temporal is replaced.
require('reflect-metadata');
// only the form of it is checked, nobody connects
process.env.DATABASE_URL = 'postgresql://nobody:nothing@127.0.0.1:1/none';
const { readFileSync } = require('node:fs');
const Module = require('node:module');
const { dirname, join, resolve } = require('node:path');
const ts = require('typescript');

const root = resolve(__dirname, '../../../..');
const base = ts.readConfigFile(
  join(root, 'tsconfig.base.json'),
  ts.sys.readFile
);
const { options } = ts.convertCompilerOptionsFromJson(
  {
    ...base.config.compilerOptions,
    module: 'commonjs',
    target: 'es2017',
    esModuleInterop: true,
    declaration: false,
    declarationMap: false,
    composite: false,
    incremental: false,
    noEmit: false,
    emitDeclarationOnly: false,
  },
  root
);
const compile = (module, file) =>
  module._compile(
    ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: options,
      fileName: file,
    }).outputText,
    file
  );
require.extensions['.ts'] = compile;
require.extensions['.tsx'] = compile;

const find = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  for (const [pattern, [target]] of Object.entries(options.paths)) {
    const prefix = pattern.replace('*', '');
    if (!prefix.startsWith('@gitroom/') || !request.startsWith(prefix))
      continue;
    return find.call(
      this,
      join(root, target.replace('*', request.slice(prefix.length))),
      ...rest
    );
  }
  return find.call(this, request, ...rest);
};

// a native module, built for the Node of the image only
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === '@sentry/profiling-node'
    ? { nodeProfilingIntegration: () => ({ name: 'none' }) }
    : load.call(this, request, ...rest);
};

const { Test } = require('@nestjs/testing');
const { ThrottlerModule } = require('@nestjs/throttler');
const { ApiModule } = require('./api.module.ts');

(async () => {
  const module = await Test.createTestingModule({
    imports: [
      ThrottlerModule.forRoot([{ ttl: 1_000, limit: 1_000 }]),
      ApiModule,
    ],
  })
    .useMocker(() => ({}))
    .compile();
  const app = module.createNestApplication({ logger: false });
  await app.listen(0, '127.0.0.1');
  const response = await fetch(
    `${await app.getUrl()}/uploads/2027/01/02/${'0f'.repeat(16)}.jpg`
  );
  console.log(
    `ANSWER ${JSON.stringify({
      status: response.status,
      retryAfter: response.headers.get('retry-after'),
      policy: !!response.headers.get('content-security-policy'),
    })}`
  );
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
