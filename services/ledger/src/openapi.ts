/**
 * Emit the OpenAPI document without starting a server or touching a database.
 *
 * `NestFactory.create` on a document-only module graph would still construct the pool, so this uses
 * a trimmed module that contains just the controllers and stubbed providers. The spec comes from the
 * decorators either way — this only avoids needing Postgres to regenerate it in CI.
 */
import 'reflect-metadata';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { LedgerController } from './ledger/ledger.controller';
import { LedgerService } from './ledger/ledger.service';

@Module({
  controllers: [LedgerController],
  providers: [{ provide: LedgerService, useValue: {} }],
})
class SpecModule {}

async function emit(): Promise<void> {
  const app = await NestFactory.create(SpecModule, { logger: false });
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('paylane ledger')
      .setDescription(
        'Double-entry ledger. Every journal entry balances to zero, the journal is append-only, ' +
          'and account balances are derived from it rather than stored.',
      )
      .setVersion('1.0.0')
      .addTag('ledger')
      .build(),
  );
  await app.close();

  const target = join(__dirname, '..', '..', '..', 'openapi', 'ledger.json');
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  console.warn(`wrote ${target}`);
}

void emit().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
