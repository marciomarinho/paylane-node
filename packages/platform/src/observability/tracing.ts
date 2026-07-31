import { diag, DiagConsoleLogger, DiagLogLevel } from '@opentelemetry/api';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';

/**
 * OpenTelemetry bootstrap.
 *
 * This must run before anything else is `require`d, because auto-instrumentation works by patching
 * modules (`http`, `pg`, `express`/`fastify`, the AWS SDK) as they load. Each service therefore has
 * a tiny `tracing.ts` entry that calls this, wired in via `node -r ./dist/tracing.js dist/main.js`
 * — the Node equivalent of the JVM version's `-javaagent`, and for the same reason: the app code
 * stays free of tracing plumbing.
 *
 * No-ops unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set, so tests and plain `node dist/main.js` are
 * unaffected.
 */
export function startTracing(serviceName: string, serviceVersion = '1.0.0'): void {
  if (process.env['OTEL_SDK_DISABLED'] === 'true' || !process.env['OTEL_EXPORTER_OTLP_ENDPOINT']) {
    return;
  }

  if (process.env['OTEL_LOG_LEVEL'] === 'debug') {
    diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.DEBUG);
  }

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: serviceName,
      [ATTR_SERVICE_VERSION]: serviceVersion,
    }),
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [
      getNodeAutoInstrumentations({
        // Noise: every readFile in the process becomes a span otherwise.
        '@opentelemetry/instrumentation-fs': { enabled: false },
        '@opentelemetry/instrumentation-dns': { enabled: false },
        // Health and metrics scrapes would otherwise dominate the trace list.
        '@opentelemetry/instrumentation-http': {
          ignoreIncomingRequestHook: (request) => {
            const url = request.url ?? '';
            return url.startsWith('/health') || url.startsWith('/metrics');
          },
        },
      }),
    ],
  });

  sdk.start();

  const shutdown = (): void => {
    void sdk.shutdown().finally(() => process.exit(0));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
