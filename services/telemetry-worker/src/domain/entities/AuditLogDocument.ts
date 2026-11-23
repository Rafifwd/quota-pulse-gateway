export type IncomingEventType = 'RequestRouted' | 'QuotaExhausted' | 'CircuitOpened';

export interface AuditLogDocument {
  readonly eventId: string;
  readonly eventType: IncomingEventType;
  readonly schemaVersion: string;
  readonly correlationId: string;
  readonly tenantId: string;
  readonly providerId: string | null;
  readonly statusCode: number | null;
  readonly latencyMs: number | null;
  readonly costUsd: number;
  readonly fallbackTriggered: boolean;
  readonly payload: Record<string, unknown>;
  readonly occurredAt: Date;
  readonly processedAt: Date;
  readonly expiresAt: Date;
}
