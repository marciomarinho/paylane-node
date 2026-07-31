import { Controller, Sse } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { map, type Observable } from 'rxjs';
import { EventBus, type PaylaneEvent } from './event-bus.service';

/**
 * One SSE frame.
 *
 * Deliberately `data`-only, with no `type`. Setting a `type` makes Nest emit an `event: <name>` line,
 * which `EventSource` dispatches to a *named* listener instead of `onmessage` — so a browser doing
 * the obvious thing sees nothing at all. The source is already a field of the payload, so naming the
 * frame buys nothing and costs every default consumer.
 */
interface SseMessage {
  data: PaylaneEvent;
}

/**
 * `GET /events` — the service's operational activity as a Server-Sent Events stream.
 *
 * SSE rather than WebSockets because the traffic is strictly one-way and SSE reconnects on its own;
 * a dashboard that has to survive a service restart gets that for free.
 */
@ApiTags('events')
@Controller('events')
export class EventsController {
  constructor(private readonly events: EventBus) {}

  @Sse()
  @ApiOperation({
    summary: 'Live operational event stream (text/event-stream)',
    description:
      'Server-Sent Events. Each event is a JSON PaylaneEvent: { at, source, message, detail }. ' +
      'The most recent events are replayed on connect so a client starts with context.',
  })
  @ApiOkResponse({ description: 'An open text/event-stream connection.' })
  stream(): Observable<SseMessage> {
    return this.events.stream.pipe(map((event) => ({ data: event })));
  }
}
