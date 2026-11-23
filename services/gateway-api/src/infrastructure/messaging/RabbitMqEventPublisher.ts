import type { Channel } from 'amqplib';
import type { EventEnvelope } from '../../domain/entities/TelemetryEvent.js';
import type { EventPublisherPort } from '../../domain/ports/EventPublisherPort.js';

export class RabbitMqEventPublisher implements EventPublisherPort {
  constructor(
    private readonly channel: Channel,
    private readonly exchangeName: string
  ) {}

  async publish(event: EventEnvelope): Promise<void> {
    const routingKey = `telemetry.${event.eventType.toLowerCase()}`;
    const body = Buffer.from(JSON.stringify(event), 'utf-8');

    const ok = this.channel.publish(this.exchangeName, routingKey, body, {
      persistent: true,
      contentType: 'application/json',
      messageId: event.eventId,
      correlationId: event.correlationId,
      timestamp: Date.now(),
      headers: {
        'x-request-id': event.correlationId,
        'x-event-type': event.eventType,
        'x-schema-version': event.schemaVersion,
      },
    });

    if (!ok) {
      throw new Error(`RabbitMQ channel write buffer saturated for event ${event.eventId}`);
    }
  }
}
