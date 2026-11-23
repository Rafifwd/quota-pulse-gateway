import type { EventEnvelope } from '../entities/TelemetryEvent.js';

export interface EventPublisherPort {
  publish(event: EventEnvelope): Promise<void>;
}
