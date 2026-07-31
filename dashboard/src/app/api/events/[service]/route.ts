import { SERVICE_URLS, type ServiceName } from '@/lib/api';

export const dynamic = 'force-dynamic';

/** Only the services that publish an operational stream. */
const STREAMABLE: ReadonlySet<ServiceName> = new Set(['payment', 'settlement']);

/**
 * Proxy a service's Server-Sent Events stream to the browser.
 *
 * The upstream body is a `ReadableStream` and is handed straight back — never buffered — so events
 * reach the browser as the service emits them and the proxy holds no state. `EventSource` in the
 * browser then reconnects on its own if a service restarts.
 *
 * Proxying (rather than pointing the browser at the services) is what keeps the whole dashboard on
 * one origin: no CORS on three services, and the services need no public port.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ service: string }> },
): Promise<Response> {
  const { service } = await context.params;
  if (!isStreamable(service)) {
    return new Response(`unknown event source '${service}'`, { status: 404 });
  }

  /**
   * Own the upstream connection's lifetime explicitly.
   *
   * An SSE connection never ends on its own, so if the browser goes away and nothing aborts the
   * upstream `fetch`, that connection is held forever. It leaks one socket per page load, and once
   * the origin's connection pool is saturated every *other* request to that service — including the
   * snapshot — queues behind the abandoned streams. Passing `request.signal` alone is not enough:
   * relaying `cancel()` from the response stream is what actually catches a client disconnect.
   */
  const upstreamAbort = new AbortController();
  const abort = (): void => upstreamAbort.abort();
  request.signal.addEventListener('abort', abort, { once: true });

  let upstream: Response;
  try {
    upstream = await fetch(`${SERVICE_URLS[service]}/events`, {
      headers: { Accept: 'text/event-stream' },
      cache: 'no-store',
      signal: upstreamAbort.signal,
    });
  } catch {
    return new Response(`event source '${service}' is unreachable`, { status: 503 });
  }

  if (!upstream.ok || !upstream.body) {
    upstreamAbort.abort();
    return new Response(`event source '${service}' returned ${String(upstream.status)}`, {
      status: 502,
    });
  }

  const reader = upstream.body.getReader();
  const relayed = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel() {
      // The browser disconnected or navigated away — release the upstream connection.
      upstreamAbort.abort();
    },
  });

  return new Response(relayed, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Defeat proxy buffering, which would otherwise batch a live feed into bursts.
      'X-Accel-Buffering': 'no',
    },
  });
}

function isStreamable(service: string): service is ServiceName {
  return STREAMABLE.has(service as ServiceName);
}
