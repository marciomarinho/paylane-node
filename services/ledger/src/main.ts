import 'reflect-metadata';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { applyGlobalPipes, logStartup, migrate, serveOpenApi } from '@paylane/platform';
import { AppModule } from './app.module';
import { loadConfig } from './config';

async function bootstrap(): Promise<void> {
  const config = loadConfig();

  // Migrate before serving, the same contract Flyway gave the JVM build: a container that is up is
  // a container whose schema is current.
  await migrate({
    connectionString: config.databaseUrl,
    directory: join(__dirname, '..', 'migrations'),
  });

  const app = await NestFactory.create(AppModule, { bufferLogs: false });
  applyGlobalPipes(app);
  serveOpenApi(app, {
    title: 'paylane ledger',
    description:
      'Double-entry ledger. Every journal entry balances to zero, the journal is append-only, and ' +
      'account balances are derived from it rather than stored. Money is integer minor units.',
    tags: ['ledger'],
  });

  await app.listen(config.port, '0.0.0.0');
  logStartup(config.serviceName, config.port, ['append-only · SERIALIZABLE']);
}

void bootstrap();
