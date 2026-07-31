import { type INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export interface ApiDocumentOptions {
  title: string;
  description: string;
  version?: string;
  tags?: readonly string[];
  /**
   * Serve the interactive Swagger UI at `/docs` as well as the raw document.
   *
   * Off for the Fastify adapter: the UI needs static-asset serving, which pulls in a
   * `@fastify/static` version tied to the Fastify major, and the machine-readable document is what
   * the contract actually is — the UI is a convenience on top of it. `openapi.json` is served either
   * way, so the generated client and the CI spec check are unaffected.
   */
  ui?: boolean;
}

/**
 * The request-validation posture, identical across services.
 *
 * `whitelist` + `forbidNonWhitelisted` mean an unrecognised field is a 400, not something quietly
 * dropped — on a payments API, a caller sending `ammountMinor` deserves to hear about it rather
 * than have the payment created for a different amount. `transform` runs the DTO constructors so
 * handlers receive real class instances, which is what makes the class-validator decorators the
 * single source of truth for both validation *and* the OpenAPI schema.
 */
export function applyGlobalPipes(app: INestApplication): void {
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      forbidUnknownValues: true,
    }),
  );
  // Nest's shutdown hooks are what let `Database.onApplicationShutdown` drain the pool on SIGTERM.
  app.enableShutdownHooks();
}

/**
 * Build the OpenAPI document from the controllers' decorators and serve it at `/docs`.
 *
 * API-first without hand-maintaining YAML: `@ApiProperty`/class-validator decorators on the DTOs
 * are the spec, `npm run openapi` writes it to `openapi/*.json`, and the dashboard's client is
 * generated from that file. A controller whose contract drifts from the committed spec shows up as
 * a diff in CI rather than as a broken frontend.
 */
export function serveOpenApi(app: INestApplication, options: ApiDocumentOptions): object {
  const builder = new DocumentBuilder()
    .setTitle(options.title)
    .setDescription(options.description)
    .setVersion(options.version ?? '1.0.0');
  for (const tag of options.tags ?? []) {
    builder.addTag(tag);
  }

  const document = SwaggerModule.createDocument(app, builder.build());
  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'openapi.json',
    swaggerUiEnabled: options.ui ?? true,
    swaggerOptions: { defaultModelsExpandDepth: 2 },
  });
  return document;
}

/** Consistent startup line: one grep-able place to see what a container actually bound to. */
export function logStartup(serviceName: string, port: number, extra: string[] = []): void {
  new Logger(serviceName).log(
    [`listening on :${port}`, `docs http://localhost:${port}/docs`, ...extra].join(' · '),
  );
}
