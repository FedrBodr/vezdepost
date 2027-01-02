// Command, run by docs/server-scripts/54-integration-secrets.sh:
//   node dist/apps/backend/src/integration.secrets.js
//     [--check | --apply [--provider a,b] [--limit n] | --errors | --rekey | --unseal]
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  PrismaRepository,
  PrismaService,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { IntegrationSecretsRepository } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.secrets.repository';
import { IntegrationSecretsService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.secrets.service';

// Not AppModule: that one starts a second poller of the assistant bots
@Module({
  providers: [
    PrismaService,
    PrismaRepository,
    IntegrationSecretsRepository,
    IntegrationSecretsService,
  ],
})
class IntegrationSecretsModule {}

const USAGE =
  'Usage: integration.secrets.js [--check | --apply [--provider a,b] [--limit n] | --errors | --rekey | --unseal]';

const readArgs = () => {
  const { values } = parseArgs({
    options: {
      check: { type: 'boolean' },
      apply: { type: 'boolean' },
      errors: { type: 'boolean' },
      rekey: { type: 'boolean' },
      unseal: { type: 'boolean' },
      provider: { type: 'string' },
      limit: { type: 'string' },
    },
  });
  const { provider, limit, ...modes } = values;
  const [mode = 'check', ...others] = Object.keys(
    modes
  ) as (keyof typeof modes)[];
  const providers = provider?.split(',');
  if (
    others.length ||
    ((provider !== undefined || limit !== undefined) && mode !== 'apply') ||
    (providers && !providers.every(Boolean)) ||
    (limit !== undefined && !/^[1-9]\d*$/.test(limit))
  ) {
    throw new Error('wrong arguments');
  }
  return { mode, providers, ...(limit ? { limit: +limit } : {}) };
};

const cleanErrors = async (service: IntegrationSecretsService) => {
  const report = await service.cleanErrors();
  return {
    ...report,
    busy: report.errors.busy + report.posts.busy,
    unreadable: [] as string[],
  };
};

async function run({ mode, ...options }: ReturnType<typeof readArgs>) {
  const app = await NestFactory.createApplicationContext(
    IntegrationSecretsModule,
    { logger: ['error'] }
  );
  try {
    const service = app.get(IntegrationSecretsService);
    const report =
      mode === 'check'
        ? await service.check()
        : mode === 'errors'
        ? await cleanErrors(service)
        : mode === 'apply'
        ? await service.apply(options)
        : mode === 'rekey'
        ? await service.rekey()
        : await service.unseal();
    console.log(JSON.stringify(report, null, 2));
    if ('busy' in report && (report.busy || report.unreadable?.length)) {
      process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}

let args: ReturnType<typeof readArgs>;
try {
  args = readArgs();
} catch {
  console.error(USAGE);
  process.exit(2);
}

run(args).catch((err) => {
  // Only the name: a Prisma message can quote the data of the query
  console.error(`Failed: ${err?.name || 'unknown error'} ${err?.code || ''}`);
  process.exit(1);
});
