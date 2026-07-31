import {
  context,
  propagation,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';

/** A flat string map — exactly what SNS/SQS message attributes reduce to. */
export type Carrier = Record<string, string>;

/**
 * Inject the current W3C trace context into a message carrier.
 *
 * This is the async hop that makes one payment a single trace. The publisher writes `traceparent`
 * into the SNS message attributes; with raw message delivery those attributes survive into SQS, and
 * the consumer extracts them so its spans join the same trace rather than starting a new one.
 * Doing it explicitly rather than relying on an auto-instrumentation to cover the messaging hop
 * means it is four readable lines that cannot silently stop working after a dependency bump.
 */
export function injectTraceContext(): Carrier {
  const carrier: Carrier = {};
  propagation.inject(context.active(), carrier);
  return carrier;
}

/**
 * Run `work` as a CONSUMER span parented to the trace context found in `carrier`.
 *
 * Returns whatever `work` returns; records the exception and marks the span ERROR on failure, then
 * rethrows so the caller's redelivery/DLQ logic is unaffected by tracing.
 */
export async function withExtractedContext<T>(
  tracerName: string,
  spanName: string,
  carrier: Carrier,
  work: (span: Span) => Promise<T>,
): Promise<T> {
  const parent = propagation.extract(context.active(), carrier);
  const tracer = trace.getTracer(tracerName);
  const span = tracer.startSpan(spanName, { kind: SpanKind.CONSUMER }, parent);
  const active = trace.setSpan(parent, span);

  try {
    return await context.with(active, () => work(span));
  } catch (error) {
    span.recordException(error instanceof Error ? error : new Error(String(error)));
    span.setStatus({ code: SpanStatusCode.ERROR });
    throw error;
  } finally {
    span.end();
  }
}

/** The current trace id, for correlating a log line or an event with a trace. */
export function currentTraceId(): string | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  return spanContext?.traceId;
}
