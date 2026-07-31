/**
 * Tracing entry point. Loaded via `node -r ./dist/tracing.js dist/main.js` so OpenTelemetry patches
 * `http`, `pg` and friends before the application requires them — the Node analogue of the JVM
 * build's `-javaagent`. No-ops unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set.
 */
import { startTracing } from '@paylane/platform';

startTracing('settlement-worker');
