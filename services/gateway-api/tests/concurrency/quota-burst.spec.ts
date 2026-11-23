import { describe, expect, it } from 'vitest';
import { EnforceQuotaUseCase } from '../../src/application/usecases/EnforceQuotaUseCase.js';
import { RouteRequestUseCase } from '../../src/application/usecases/RouteRequestUseCase.js';
import type { EventEnvelope } from '../../src/domain/entities/TelemetryEvent.js';
import type { RoutingPolicy, Tenant } from '../../src/domain/entities/TenantPolicy.js';
import { IdempotencyConflictError, QuotaExhaustedError } from '../../src/domain/errors/GatewayErrors.js';
import type { EventPublisherPort } from '../../src/domain/ports/EventPublisherPort.js';
import type { PolicyRepositoryPort } from '../../src/domain/ports/PolicyRepositoryPort.js';
import type { UpstreamClientPort, UpstreamResponse } from '../../src/domain/ports/UpstreamClientPort.js';
import { InMemoryQuotaGovernor } from '../../src/infrastructure/memory/InMemoryQuotaGovernor.js';
import { InMemoryCircuitBreaker, InMemoryIdempotencyStore } from '../unit/route-request.spec.js';

function createBurstTenant(allowFallback: boolean, primaryLimit = 10): Tenant {
  const policy: RoutingPolicy = {
    id: 'burst-policy',
    tenantId: 'burst-tenant',
    capability: 'route-matrix',
    failOpenOnRedisError: false,
    allowFallbackOnQuotaExhausted: allowFallback,
    allowFallbackOnCircuitOpen: true,
    tiers: allowFallback
      ? [
          {
            provider: {
              id: 'primary-paid',
              name: 'Primary Paid',
              baseUrl: 'mock://primary',
              tierType: 'PAID_PRIMARY',
              costPerUnitUsd: 0.01,
              timeoutMs: 2000,
              isEnabled: true,
            },
            priorityOrder: 1,
            maxRequests: primaryLimit,
            windowMs: 60000,
          },
          {
            provider: {
              id: 'fallback-free',
              name: 'Fallback Free',
              baseUrl: 'mock://fallback',
              tierType: 'FREE_FALLBACK',
              costPerUnitUsd: 0,
              timeoutMs: 2000,
              isEnabled: true,
            },
            priorityOrder: 2,
            maxRequests: 500,
            windowMs: 60000,
          },
        ]
      : [
          {
            provider: {
              id: 'primary-paid',
              name: 'Primary Paid',
              baseUrl: 'mock://primary',
              tierType: 'PAID_PRIMARY',
              costPerUnitUsd: 0.01,
              timeoutMs: 2000,
              isEnabled: true,
            },
            priorityOrder: 1,
            maxRequests: primaryLimit,
            windowMs: 60000,
          },
        ],
  };

  return {
    id: 'burst-tenant',
    slug: 'burst-tenant',
    name: 'Burst Verification Tenant',
    isActive: true,
    policies: [policy],
  };
}

class StaticPolicyRepo implements PolicyRepositoryPort {
  constructor(private readonly tenant: Tenant) {}
  async findTenantByApiKey(): Promise<Tenant | null> {
    return this.tenant;
  }
  async findTenantById(): Promise<Tenant | null> {
    return this.tenant;
  }
  async findPolicy(_tenantId: string, capability: string): Promise<RoutingPolicy | null> {
    return this.tenant.policies.find((p) => p.capability === capability) ?? null;
  }
}

class MemoryPublisher implements EventPublisherPort {
  public readonly events: EventEnvelope[] = [];
  async publish(event: EventEnvelope): Promise<void> {
    this.events.push(event);
  }
}

describe('Parallel Concurrency Burst Verification (0 Quota Leak)', () => {
  it('enforces exact cap under 100 parallel requests (strict mode: 10 allowed, 90 rejected with 429)', async () => {
    let primaryHits = 0;
    const publisher = new MemoryPublisher();

    const upstream: UpstreamClientPort = {
      async invoke(provider): Promise<UpstreamResponse> {
        // Artificial async jitter to maximize concurrent interleaving
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 5)));
        if (provider.id === 'primary-paid') primaryHits++;
        return { statusCode: 200, latencyMs: 3, data: { ok: true } };
      },
    };

    const useCase = new RouteRequestUseCase({
      policyRepository: new StaticPolicyRepo(createBurstTenant(false, 10)),
      enforceQuota: new EnforceQuotaUseCase(new InMemoryQuotaGovernor(), new InMemoryQuotaGovernor()),
      idempotencyStore: new InMemoryIdempotencyStore(),
      circuitBreaker: new InMemoryCircuitBreaker(),
      upstreamClient: upstream,
      eventPublisher: publisher,
      idempotencyTtlMs: 60000,
    });

    const settled = await Promise.allSettled(
      Array.from({ length: 100 }, (_, idx) =>
        useCase.execute({
          apiKey: 'sk-burst',
          capability: 'route-matrix',
          costUnits: 1,
          correlationId: `burst-strict-${idx}`,
          payload: { seq: idx },
        })
      )
    );

    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');

    expect(primaryHits).toBe(10);
    expect(fulfilled).toHaveLength(10);
    expect(rejected).toHaveLength(90);
    expect(rejected.every((r) => r.reason instanceof QuotaExhaustedError)).toBe(true);
  });

  it('deterministically fails over 90 excess requests to free tier under 100 parallel burst (0 quota leak)', async () => {
    let primaryHits = 0;
    let fallbackHits = 0;
    const publisher = new MemoryPublisher();

    const upstream: UpstreamClientPort = {
      async invoke(provider): Promise<UpstreamResponse> {
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 5)));
        if (provider.id === 'primary-paid') primaryHits++;
        if (provider.id === 'fallback-free') fallbackHits++;
        return { statusCode: 200, latencyMs: 4, data: { provider: provider.id } };
      },
    };

    const useCase = new RouteRequestUseCase({
      policyRepository: new StaticPolicyRepo(createBurstTenant(true, 10)),
      enforceQuota: new EnforceQuotaUseCase(new InMemoryQuotaGovernor(), new InMemoryQuotaGovernor()),
      idempotencyStore: new InMemoryIdempotencyStore(),
      circuitBreaker: new InMemoryCircuitBreaker(),
      upstreamClient: upstream,
      eventPublisher: publisher,
      idempotencyTtlMs: 60000,
    });

    const results = await Promise.all(
      Array.from({ length: 100 }, (_, idx) =>
        useCase.execute({
          apiKey: 'sk-burst',
          capability: 'route-matrix',
          costUnits: 1,
          correlationId: `burst-fallback-${idx}`,
          payload: { seq: idx },
        })
      )
    );

    expect(primaryHits).toBe(10);
    expect(fallbackHits).toBe(90);
    expect(results.filter((r) => !r.fallbackTriggered)).toHaveLength(10);
    expect(results.filter((r) => r.fallbackTriggered)).toHaveLength(90);

    await new Promise((r) => setTimeout(r, 10));
    const quotaExhaustedEvents = publisher.events.filter((e) => e.eventType === 'QuotaExhausted');
    const routedEvents = publisher.events.filter((e) => e.eventType === 'RequestRouted');
    expect(quotaExhaustedEvents).toHaveLength(90);
    expect(routedEvents).toHaveLength(100);
  });

  it('guarantees at-most-once upstream execution under 50 parallel requests sharing one X-Idempotency-Key', async () => {
    let upstreamInvocations = 0;

    const upstream: UpstreamClientPort = {
      async invoke(): Promise<UpstreamResponse> {
        upstreamInvocations++;
        await new Promise((r) => setTimeout(r, 20));
        return { statusCode: 200, latencyMs: 20, data: { chargeId: 'chg-001' } };
      },
    };

    const useCase = new RouteRequestUseCase({
      policyRepository: new StaticPolicyRepo(createBurstTenant(false, 100)),
      enforceQuota: new EnforceQuotaUseCase(new InMemoryQuotaGovernor(), new InMemoryQuotaGovernor()),
      idempotencyStore: new InMemoryIdempotencyStore(),
      circuitBreaker: new InMemoryCircuitBreaker(),
      upstreamClient: upstream,
      eventPublisher: new MemoryPublisher(),
      idempotencyTtlMs: 60000,
    });

    const settled = await Promise.allSettled(
      Array.from({ length: 50 }, (_, idx) =>
        useCase.execute({
          apiKey: 'sk-burst',
          capability: 'route-matrix',
          costUnits: 1,
          correlationId: `idem-burst-${idx}`,
          idempotencyKey: 'shared-idem-key-001',
          payload: { amount: 50000 },
        })
      )
    );

    const successes = settled.filter((r) => r.status === 'fulfilled');
    const conflicts = settled.filter((r) => r.status === 'rejected');

    expect(upstreamInvocations).toBe(1);
    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(49);
    expect(conflicts.every((r) => r.reason instanceof IdempotencyConflictError)).toBe(true);
  });
});
