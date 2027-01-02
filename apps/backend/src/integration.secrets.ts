// Command, run by docs/server-scripts/54-integration-secrets.sh:
//   node dist/apps/backend/src/integration.secrets.js [--check | --unseal]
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

async function run(mode: string) {
  const app = await NestFactory.createApplicationContext(
    IntegrationSecretsModule,
    { logger: ['error'] }
  );
  try {
    const service = app.get(IntegrationSecretsService);
    if (mode === '--check') {
      console.log(JSON.stringify(await service.check(), null, 2));
      return;
    }
    const report = await service.unseal();
    console.log(JSON.stringify(report, null, 2));
    if (report.busy || report.unreadable.length) {
      process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}

const [mode = '--check', ...rest] = process.argv.slice(2);
if (rest.length || !['--check', '--unseal'].includes(mode)) {
  console.error('Usage: integration.secrets.js [--check | --unseal]');
  process.exit(2);
}

run(mode).catch((err) => {
  // Only the name: a Prisma message can quote the data of the query
  console.error(`Failed: ${err?.name || 'unknown error'} ${err?.code || ''}`);
  process.exit(1);
});
