import { describe, expect, it } from 'vitest';
import { ProcessTelemetryEventUseCase } from '../../src/application/usecases/ProcessTelemetryEventUseCase.js';
import type { AuditLogDocument } from '../../src/domain/entities/AuditLogDocument.js';
import type { DeadLetterDocument } from '../../src/domain/entities/DeadLetterDocument.js';
import type { IncomingTelemetryEvent } from '../../src/domain/entities/IncomingTelemetryEvent.js';
import type { AuditLogRepositoryPort } from '../../src/domain/ports/AuditLogRepositoryPort.js';
import type { DeadLetterRepositoryPort } from '../../src/domain/ports/DeadLetterRepositoryPort.js';

class InMemoryAuditRepo implements AuditLogRepositoryPort {
  public readonly docs = new Map<string, AuditLogDocument>();
  public readonly rollups = new Map<string, { count: number; costUsd: number }>();
  public failuresRemaining = 0;

  async existsByEventId(eventId: string): Promise<boolean> {
    if (this.failuresRemaining > 0) {
      this.failuresRemaining--;
      throw new Error('MongoNetworkError: transient connection reset');
    }
    return this.docs.has(eventId);
  }

  async saveAuditLog(doc: AuditLogDocument): Promise<'inserted' | 'duplicate'> {
    if (this.docs.has(doc.eventId)) {
      return 'duplicate';
    }
    this.docs.set(doc.eventId, doc);
    return 'inserted';
  }

  async incrementTenantCostRollup(
    tenantId: string,
    providerId: string,
    costUsd: number,
    _latencyMs: number,
    bucketDate: string
  ): Promise<void> {
    const key = `${tenantId}:${providerId}:${bucketDate}`;
    const existing = this.rollups.get(key) ?? { count: 0, costUsd: 0 };
    this.rollups.set(key, {
      count: existing.count + 1,
      costUsd: Number((existing.costUsd + costUsd).toFixed(6)),
    });
  }
}

class InMemoryDeadLetterRepo implements DeadLetterRepositoryPort {
  public readonly items: DeadLetterDocument[] = [];
  async saveDeadLetter(doc: DeadLetterDocument): Promise<void> {
    this.items.push(doc);
  }
}

function makeEvent(eventId = 'evt-1001'): IncomingTelemetryEvent {
  return {
    eventId,
    eventType: 'RequestRouted',
    schemaVersion: '1.0.0',
    correlationId: 'corr-xyz-99',
    occurredAt: '2026-11-23T12:00:00.000Z',
    tenantId: 'astra-sera-fleet',
    payload: {
      capability: 'route-matrix',
      providerId: 'primary-maps-api',
      statusCode: 200,
      latencyMs: 34,
      costUsd: 0.005,
      fallbackTriggered: false,
    },
  };
}

describe('ProcessTelemetryEventUseCase (Idempotency, Backoff & DLQ)', () => {
  it('guarantees idempotent consumption across 10 duplicate broker redeliveries', async () => {
    const auditRepo = new InMemoryAuditRepo();
    const dlqRepo = new InMemoryDeadLetterRepo();
    const useCase = new ProcessTelemetryEventUseCase(auditRepo, dlqRepo, {
      maxRetries: 3,
      baseBackoffMs: 1,
      eventTtlDays: 30,
      sleep: async () => undefined,
    });

    const event = makeEvent('evt-dup-1');
    const outcomes = [];
    for (let i = 0; i < 10; i++) {
      outcomes.push(await useCase.execute(event));
    }

    expect(outcomes[0]?.status).toBe('processed');
    expect(outcomes.slice(1).every((o) => o.status === 'duplicate')).toBe(true);
    expect(auditRepo.docs.size).toBe(1);
    expect(auditRepo.rollups.get('astra-sera-fleet:primary-maps-api:2026-11-23')).toEqual({
      count: 1,
      costUsd: 0.005,
    });
  });

  it('retries transient MongoDB errors with exponential backoff and succeeds on 3rd attempt', async () => {
    const auditRepo = new InMemoryAuditRepo();
    auditRepo.failuresRemaining = 2;
    const dlqRepo = new InMemoryDeadLetterRepo();
    const delays: number[] = [];

    const useCase = new ProcessTelemetryEventUseCase(auditRepo, dlqRepo, {
      maxRetries: 3,
      baseBackoffMs: 50,
      eventTtlDays: 30,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    const outcome = await useCase.execute(makeEvent('evt-retry-1'));

    expect(outcome.status).toBe('processed');
    expect(outcome.attempts).toBe(3);
    expect(delays).toEqual([50, 100]);
    expect(dlqRepo.items).toHaveLength(0);
  });

  it('routes event to Dead-Letter Queue (DLQ) after exhausting maxRetries on persistent DB outage', async () => {
    const auditRepo = new InMemoryAuditRepo();
    auditRepo.failuresRemaining = 10;
    const dlqRepo = new InMemoryDeadLetterRepo();

    const useCase = new ProcessTelemetryEventUseCase(auditRepo, dlqRepo, {
      maxRetries: 2,
      baseBackoffMs: 10,
      eventTtlDays: 30,
      sleep: async () => undefined,
    });

    const outcome = await useCase.execute(makeEvent('evt-dlq-1'));

    expect(outcome.status).toBe('dead_lettered');
    expect(outcome.attempts).toBe(3);
    expect(dlqRepo.items).toHaveLength(1);
    expect(dlqRepo.items[0]?.eventId).toBe('evt-dlq-1');
    expect(dlqRepo.items[0]?.correlationId).toBe('corr-xyz-99');
    expect(dlqRepo.items[0]?.retryCount).toBe(2);
  });

  it('routes malformed poison payload directly to Dead-Letter Queue without crashing', async () => {
    const auditRepo = new InMemoryAuditRepo();
    const dlqRepo = new InMemoryDeadLetterRepo();
    const useCase = new ProcessTelemetryEventUseCase(auditRepo, dlqRepo, {
      maxRetries: 3,
      baseBackoffMs: 10,
      eventTtlDays: 30,
      sleep: async () => undefined,
    });

    const outcome = await useCase.executeRaw('{not-valid-json');
    expect(outcome.status).toBe('dead_lettered');
    expect(dlqRepo.items).toHaveLength(1);
    expect(dlqRepo.items[0]?.rawMessage).toBe('{not-valid-json');
  });
});
