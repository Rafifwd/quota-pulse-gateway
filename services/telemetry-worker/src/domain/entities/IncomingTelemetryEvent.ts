import type { IncomingEventType } from './AuditLogDocument.js';

export interface IncomingTelemetryEvent {
  readonly eventId: string;
  readonly eventType: IncomingEventType;
  readonly schemaVersion: string;
  readonly correlationId: string;
  readonly occurredAt: string;
  readonly tenantId: string;
  readonly payload: Record<string, unknown>;
}
