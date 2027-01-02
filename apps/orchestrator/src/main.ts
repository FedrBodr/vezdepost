import { initializeSentry } from '@gitroom/nestjs-libraries/sentry/initialize.sentry';
initializeSentry('orchestrator', true);
import 'source-map-support/register';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
dayjs.extend(utc);

import { NestFactory } from '@nestjs/core';
import { PaymentProviderManager } from '@gitroom/nestjs-libraries/services/payment/payment.provider.manager';
import { AppModule } from '@gitroom/orchestrator/app.module';
import { checkIntegrationSecrets } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.secrets.service';
import * as dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');

async function bootstrap() {
  // With a wrong key every publication and token refresh would fail
  await checkIntegrationSecrets().catch((err) => {
    console.error(`Not starting: ${err?.message || err}`);
    process.exit(1);
  });

  const app = await NestFactory.create(AppModule);
  app.get(PaymentProviderManager, { strict: false }).checkSettings();
  app.enableShutdownHooks();
  const port = process.env.ORCHESTRATOR_PORT || 3002;
  await app.listen(port);
  console.log(`Orchestrator health check listening on port ${port}`);
}


bootstrap();
