import { randomUUID } from 'node:crypto';
import type { AuditLogDocument } from '../../domain/entities/AuditLogDocument.js';
import type { IncomingTelemetryEvent } from '../../domain/entities/IncomingTelemetryEvent.js';
import type { AuditLogRepositoryPort } from '../../domain/ports/AuditLogRepositoryPort.js';
import type { DeadLetterRepositoryPort } from '../../domain/ports/DeadLetterRepositoryPort.js';

export interface ProcessTelemetryConfig {
  readonly maxRetries: number;
  readonly baseBackoffMs: number;
  readonly eventTtlDays: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface ProcessOutcome {
  readonly status: 'processed' | 'duplicate' | 'dead_lettered';
  readonly eventId: string;
  readonly attempts: number;
}

const VALID_EVENT_TYPES = new Set(['RequestRouted', 'QuotaExhausted', 'CircuitOpened']);

/**
 * Idempotent event processor with bounded exponential backoff retries and
 * deterministic Dead-Letter Queue (DLQ) fallback on poison payloads or persistent outages.
 */
export class ProcessTelemetryEventUseCase {
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(
    private readonly auditRepo: AuditLogRepositoryPort,
    private readonly deadLetterRepo: DeadLetterRepositoryPort,
    private readonly config: ProcessTelemetryConfig
  ) {
    this.sleepFn =
      config.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async executeRaw(rawMessage: string): Promise<ProcessOutcome> {
    let parsed: IncomingTelemetryEvent;
    try {
      parsed = this.parseAndValidateEvent(rawMessage);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Malformed JSON event payload';
      const fallbackId = `poison-${randomUUID()}`;
      await this.deadLetterRepo.saveDeadLetter({
        eventId: fallbackId,
        rawMessage,
        errorReason: reason,
        retryCount: 0,
        correlationId: null,
        failedAt: new Date(),
      });
      return { status: 'dead_lettered', eventId: fallbackId, attempts: 0 };
    }

    return this.execute(parsed, rawMessage);
  }

  async execute(
    event: IncomingTelemetryEvent,
    rawMessage: string = JSON.stringify(event)
  ): Promise<ProcessOutcome> {
    let lastError: unknown;
    const totalAttempts = this.config.maxRetries + 1;

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      try {
        const alreadyExists = await this.auditRepo.existsByEventId(event.eventId);
        if (alreadyExists) {
          return { status: 'duplicate', eventId: event.eventId, attempts: attempt };
        }

        const doc = this.toAuditDocument(event);
        const saveOutcome = await this.auditRepo.saveAuditLog(doc);
        if (saveOutcome === 'duplicate') {
          return { status: 'duplicate', eventId: event.eventId, attempts: attempt };
        }

        if (event.eventType === 'RequestRouted' && doc.providerId) {
          const bucketDate = doc.occurredAt.toISOString().slice(0, 10);
          await this.auditRepo.incrementTenantCostRollup(
            doc.tenantId,
            doc.providerId,
            doc.costUsd,
            doc.latencyMs ?? 0,
            bucketDate
          );
        }

        return { status: 'processed', eventId: event.eventId, attempts: attempt };
      } catch (error) {
        lastError = error;
        if (attempt < totalAttempts) {
          const delayMs = this.config.baseBackoffMs * Math.pow(2, attempt - 1);
          await this.sleepFn(delayMs);
        }
      }
    }

    const reason = lastError instanceof Error ? lastError.message : 'Unknown persistence error';
    await this.deadLetterRepo.saveDeadLetter({
      eventId: event.eventId,
      rawMessage,
      errorReason: reason,
      retryCount: this.config.maxRetries,
      correlationId: event.correlationId,
      failedAt: new Date(),
    });

    return { status: 'dead_lettered', eventId: event.eventId, attempts: totalAttempts };
  }

  private parseAndValidateEvent(rawMessage: string): IncomingTelemetryEvent {
    const obj = JSON.parse(rawMessage) as Partial<IncomingTelemetryEvent>;
    if (
      !obj ||
      typeof obj.eventId !== 'string' ||
      typeof obj.eventType !== 'string' ||
      !VALID_EVENT_TYPES.has(obj.eventType) ||
      typeof obj.correlationId !== 'string' ||
      typeof obj.tenantId !== 'string' ||
      typeof obj.occurredAt !== 'string' ||
      typeof obj.payload !== 'object' ||
      obj.payload === null
    ) {
      throw new Error('Invalid event envelope schema');
    }

    return {
      eventId: obj.eventId,
      eventType: obj.eventType,
      schemaVersion: typeof obj.schemaVersion === 'string' ? obj.schemaVersion : '1.0.0',
      correlationId: obj.correlationId,
      occurredAt: obj.occurredAt,
      tenantId: obj.tenantId,
      payload: obj.payload,
    };
  }

  private toAuditDocument(event: IncomingTelemetryEvent): AuditLogDocument {
    const processedAt = new Date();
    const occurredAt = Number.isNaN(Date.parse(event.occurredAt))
      ? processedAt
      : new Date(event.occurredAt);
    const expiresAt = new Date(
      processedAt.getTime() + this.config.eventTtlDays * 24 * 60 * 60 * 1000
    );

    const payload = event.payload;
    const providerId = typeof payload.providerId === 'string' ? payload.providerId : null;
    const statusCode = typeof payload.statusCode === 'number' ? payload.statusCode : null;
    const latencyMs = typeof payload.latencyMs === 'number' ? payload.latencyMs : null;
    const costUsd = typeof payload.costUsd === 'number' ? payload.costUsd : 0;
    const fallbackTriggered = Boolean(payload.fallbackTriggered);

    return {
      eventId: event.eventId,
      eventType: event.eventType,
      schemaVersion: event.schemaVersion,
      correlationId: event.correlationId,
      tenantId: event.tenantId,
      providerId,
      statusCode,
      latencyMs,
      costUsd,
      fallbackTriggered,
      payload,
      occurredAt,
      processedAt,
      expiresAt,
    };
  }
}
