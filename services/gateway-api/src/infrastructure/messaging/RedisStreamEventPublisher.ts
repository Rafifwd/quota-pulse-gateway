import type { Redis } from 'ioredis';
import type { EventEnvelope } from '../../domain/entities/TelemetryEvent.js';
import type { EventPublisherPort } from '../../domain/ports/EventPublisherPort.js';

export class RedisStreamEventPublisher implements EventPublisherPort {
  constructor(
    private readonly redis: Redis,
    private readonly streamKey: string,
    private readonly maxLen = 50000
  ) {}

  async publish(event: EventEnvelope): Promise<void> {
    await this.redis.xadd(
      this.streamKey,
      'MAXLEN',
      '~',
      String(this.maxLen),
      '*',
      'eventId',
      event.eventId,
      'eventType',
      event.eventType,
      'correlationId',
      event.correlationId,
      'payload',
      JSON.stringify(event)
    );
  }
}
