import { firstValueFrom, take, toArray } from 'rxjs';
import { EventBus, type PaylaneEvent } from './event-bus.service';

describe('EventBus', () => {
  it('publishes an event to a subscriber', async () => {
    const bus = new EventBus();
    const received = firstValueFrom(bus.stream.pipe(take(1)));

    bus.emit('outbox', 'scan → 1 pending event row(s)', { pending: 1 });

    const event = await received;
    expect(event).toMatchObject({
      source: 'outbox',
      message: 'scan → 1 pending event row(s)',
      detail: { pending: 1 },
    });
    expect(Date.parse(event.at)).not.toBeNaN();
  });

  it('omits detail entirely when none is given', async () => {
    const bus = new EventBus();
    const received = firstValueFrom(bus.stream.pipe(take(1)));
    bus.emit('api', 'no detail');
    expect(Object.hasOwn(await received, 'detail')).toBe(false);
  });

  /**
   * A dashboard that connects mid-flight should see context immediately rather than an empty panel,
   * so the buffer is replayed to new subscribers.
   */
  it('replays recent events to a subscriber that arrives late', async () => {
    const bus = new EventBus();
    bus.emit('api', 'first');
    bus.emit('sns', 'second');

    const replayed = await firstValueFrom(bus.stream.pipe(take(2), toArray()));
    expect(replayed.map((event: PaylaneEvent) => event.message)).toEqual(['first', 'second']);
  });

  /** Bounded on purpose: this is a live view, not storage. */
  it('bounds the replay buffer', async () => {
    const bus = new EventBus();
    for (let i = 0; i < 60; i++) {
      bus.emit('api', `event-${String(i)}`);
    }

    const replayed = await firstValueFrom(bus.stream.pipe(take(40), toArray()));
    expect(replayed).toHaveLength(40);
    // The oldest were dropped; the newest survive.
    expect(replayed.at(-1)?.message).toBe('event-59');
    expect(replayed.at(0)?.message).toBe('event-20');
  });

  it('serves multiple independent subscribers', async () => {
    const bus = new EventBus();
    const first = firstValueFrom(bus.stream.pipe(take(1)));
    const second = firstValueFrom(bus.stream.pipe(take(1)));

    bus.emit('worker', 'dedupe MISS');

    expect((await first).message).toBe('dedupe MISS');
    expect((await second).message).toBe('dedupe MISS');
  });
});
