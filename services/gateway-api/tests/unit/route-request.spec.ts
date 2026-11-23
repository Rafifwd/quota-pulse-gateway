import { describe, expect, it } from 'vitest';
import { EnforceQuotaUseCase } from '../../src/application/usecases/EnforceQuotaUseCase.js';
import { GetTenantQuotaStatusUseCase } from '../../src/application/usecases/GetTenantQuotaStatusUseCase.js';
import { RouteRequestUseCase } from '../../src/application/usecases/RouteRequestUseCase.js';
import type { EventEnvelope } from '../../src/domain/entities/TelemetryEvent.js';
import type { RoutingPolicy, Tenant, UpstreamProvider } from '../../src/domain/entities/TenantPolicy.js';
import {
  IdempotencyConflictError,
  RedisUnavailableError,
  UnauthorizedTenantError,
} from '../../src/domain/errors/GatewayErrors.js';
import type { CircuitBreakerPort } from '../../src/domain/ports/CircuitBreakerPort.js';
import type { EventPublisherPort } from '../../src/domain/ports/EventPublisherPort.js';
import type {
  IdempotencyAcquireResult,
  IdempotencyStorePort,
} from '../../src/domain/ports/IdempotencyStorePort.js';
import type { PolicyRepositoryPort } from '../../src/domain/ports/PolicyRepositoryPort.js';
import type { QuotaAcquireInput, QuotaGovernorPort } from '../../src/domain/ports/QuotaGovernorPort.js';
import type {
  UpstreamClientPort,
  UpstreamRequest,
  UpstreamResponse,
} from '../../src/domain/ports/UpstreamClientPort.js';
import type { CircuitStatus, CircuitTransitionResult } from '../../src/domain/value-objects/CircuitState.js';
import type {
  CachedIdempotentResponse,
  IdempotencyRecord,
  QuotaCheckResult,
} from '../../src/domain/value-objects/QuotaDecision.js';
import { InMemoryQuotaGovernor } from '../../src/infrastructure/memory/InMemoryQuotaGovernor.js';

export class InMemoryIdempotencyStore implements IdempotencyStorePort {
  private readonly records = new Map<string, IdempotencyRecord>();

  async tryAcquireLock(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string
  ): Promise<IdempotencyAcquireResult> {
    const key = `${tenantId}:${idempotencyKey}`;
    const existing = this.records.get(key);
    if (existing) {
      return { acquired: false, existing };
    }
    this.records.set(key, {
      status: 'IN_PROGRESS',
      correlationId,
      startedAtMs: Date.now(),
    });
    return { acquired: true };
  }

  async saveCompletedResponse(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string,
    response: CachedIdempotentResponse
  ): Promise<void> {
    this.records.set(`${tenantId}:${idempotencyKey}`, {
      status: 'COMPLETED',
      correlationId,
      completedAtMs: Date.now(),
      response,
    });
  }

  async releaseLock(tenantId: string, idempotencyKey: string): Promise<void> {
    this.records.delete(`${tenantId}:${idempotencyKey}`);
  }
}

export class InMemoryCircuitBreaker implements CircuitBreakerPort {
  private readonly states = new Map<string, { state: CircuitStatus; failures: number }>();

  constructor(
    private readonly threshold = 3,
    private readonly cooldownMs = 15000
  ) {}

  async canExecute(providerId: string): Promise<{ allowed: boolean; state: CircuitStatus }> {
    const entry = this.states.get(providerId) ?? { state: 'CLOSED' as CircuitStatus, failures: 0 };
    return { allowed: entry.state !== 'OPEN', state: entry.state };
  }

  async recordSuccess(providerId: string): Promise<CircuitTransitionResult> {
    const prev = this.states.get(providerId)?.state ?? 'CLOSED';
    this.states.set(providerId, { state: 'CLOSED', failures: 0 });
    return {
      previousState: prev,
      currentState: 'CLOSED',
      failureCount: 0,
      trippedToOpen: false,
      cooldownMs: this.cooldownMs,
    };
  }

  async recordFailure(providerId: string): Promise<CircuitTransitionResult> {
    const current = this.states.get(providerId) ?? { state: 'CLOSED' as CircuitStatus, failures: 0 };
    const failures = current.failures + 1;
    const tripped = failures >= this.threshold && current.state !== 'OPEN';
    const nextState: CircuitStatus = failures >= this.threshold ? 'OPEN' : 'CLOSED';
    this.states.set(providerId, { state: nextState, failures });
    return {
      previousState: current.state,
      currentState: nextState,
      failureCount: failures,
      trippedToOpen: tripped,
      cooldownMs: this.cooldownMs,
    };
  }

  async getState(providerId: string): Promise<CircuitStatus> {
    return this.states.get(providerId)?.state ?? 'CLOSED';
  }
}

export function createTestTenant(overrides?: { failOpen?: boolean; primaryLimit?: number }): Tenant {
  const primaryProvider: UpstreamProvider = {
    id: 'primary-maps-api',
    name: 'Primary Paid Maps API',
    baseUrl: 'mock://primary',
    tierType: 'PAID_PRIMARY',
    costPerUnitUsd: 0.005,
    timeoutMs: 2000,
    isEnabled: true,
  };

  const fallbackProvider: UpstreamProvider = {
    id: 'fallback-osm-free',
    name: 'Fallback Free OSM Tier',
    baseUrl: 'mock://fallback',
    tierType: 'FREE_FALLBACK',
    costPerUnitUsd: 0,
    timeoutMs: 2000,
    isEnabled: true,
  };

  const policy: RoutingPolicy = {
    id: 'policy-1',
    tenantId: 'astra-sera-fleet',
    capability: 'route-matrix',
    failOpenOnRedisError: overrides?.failOpen ?? false,
    allowFallbackOnQuotaExhausted: true,
    allowFallbackOnCircuitOpen: true,
    tiers: [
      {
        provider: primaryProvider,
        priorityOrder: 1,
        maxRequests: overrides?.primaryLimit ?? 10,
        windowMs: 60000,
      },
      {
        provider: fallbackProvider,
        priorityOrder: 2,
        maxRequests: 500,
        windowMs: 60000,
      },
    ],
  };

  return {
    id: 'astra-sera-fleet',
    slug: 'astra-sera-fleet',
    name: 'Astra SERA Fleet',
    isActive: true,
    policies: [policy],
  };
}

class InMemoryPolicyRepo implements PolicyRepositoryPort {
  constructor(private readonly tenant: Tenant) {}

  async findTenantByApiKey(apiKey: string): Promise<Tenant | null> {
    return apiKey === 'sk-valid' ? this.tenant : null;
  }

  async findTenantById(tenantId: string): Promise<Tenant | null> {
    return tenantId === this.tenant.id || tenantId === this.tenant.slug ? this.tenant : null;
  }

  async findPolicy(tenantId: string, capability: string): Promise<RoutingPolicy | null> {
    if (tenantId !== this.tenant.id) return null;
    return this.tenant.policies.find((p) => p.capability === capability) ?? null;
  }
}

class RecordingEventPublisher implements EventPublisherPort {
  public readonly events: EventEnvelope[] = [];

  async publish(event: EventEnvelope): Promise<void> {
    this.events.push(event);
  }
}

describe('RouteRequestUseCase (Clean Architecture Unit Suite)', () => {
  it('routes happy-path request to primary provider and emits RequestRouted with X-Request-Id', async () => {
    const tenant = createTestTenant();
    const governor = new InMemoryQuotaGovernor();
    const publisher = new RecordingEventPublisher();
    const upstreamCalls: Array<{ providerId: string; correlationId: string }> = [];

    const upstream: UpstreamClientPort = {
      async invoke(provider, req): Promise<UpstreamResponse> {
        upstreamCalls.push({ providerId: provider.id, correlationId: req.correlationId });
        return { statusCode: 200, latencyMs: 18, data: { distanceKm: 120 } };
      },
    };

    const useCase = new RouteRequestUseCase({
      policyRepository: new InMemoryPolicyRepo(tenant),
      enforceQuota: new EnforceQuotaUseCase(governor, new InMemoryQuotaGovernor(undefined, true)),
      idempotencyStore: new InMemoryIdempotencyStore(),
      circuitBreaker: new InMemoryCircuitBreaker(),
      upstreamClient: upstream,
      eventPublisher: publisher,
      idempotencyTtlMs: 60000,
    });

    const result = await useCase.execute({
      apiKey: 'sk-valid',
      capability: 'route-matrix',
      costUnits: 1,
      correlationId: 'corr-happy-001',
      payload: { origin: 'JKT', destination: 'BDG' },
    });

    expect(result.providerId).toBe('primary-maps-api');
    expect(result.fallbackTriggered).toBe(false);
    expect(result.remainingQuota).toBe(9);
    expect(result.costUsd).toBe(0.005);
    expect(upstreamCalls).toEqual([{ providerId: 'primary-maps-api', correlationId: 'corr-happy-001' }]);

    await new Promise((r) => setTimeout(r, 10));
    expect(publisher.events).toHaveLength(1);
    expect(publisher.events[0]?.eventType).toBe('RequestRouted');
    expect(publisher.events[0]?.correlationId).toBe('corr-happy-001');
  });

  it('rejects invalid X-Api-Key with UnauthorizedTenantError (401)', async () => {
    const useCase = new RouteRequestUseCase({
      policyRepository: new InMemoryPolicyRepo(createTestTenant()),
      enforceQuota: new EnforceQuotaUseCase(new InMemoryQuotaGovernor(), new InMemoryQuotaGovernor()),
      idempotencyStore: new InMemoryIdempotencyStore(),
      circuitBreaker: new InMemoryCircuitBreaker(),
      upstreamClient: {
        async invoke() {
          return { statusCode: 200, latencyMs: 1, data: {} };
        },
      },
      eventPublisher: new RecordingEventPublisher(),
      idempotencyTtlMs: 60000,
    });

    await expect(
      useCase.execute({
        apiKey: 'sk-wrong',
        capability: 'route-matrix',
        costUnits: 1,
        correlationId: 'corr-401',
        payload: {},
      })
    ).rejects.toBeInstanceOf(UnauthorizedTenantError);
  });

  it('enforces idempotency lock: returns cached replay after completion and 409 while in-flight', async () => {
    let upstreamCount = 0;
    let releaseUpstream!: () => void;
    const upstreamGate = new Promise<void>((resolve) => {
      releaseUpstream = resolve;
    });

    const upstream: UpstreamClientPort = {
      async invoke(): Promise<UpstreamResponse> {
        upstreamCount++;
        await upstreamGate;
        return { statusCode: 200, latencyMs: 25, data: { bookingId: 'bk-99' } };
      },
    };

    const useCase = new RouteRequestUseCase({
      policyRepository: new InMemoryPolicyRepo(createTestTenant()),
      enforceQuota: new EnforceQuotaUseCase(new InMemoryQuotaGovernor(), new InMemoryQuotaGovernor()),
      idempotencyStore: new InMemoryIdempotencyStore(),
      circuitBreaker: new InMemoryCircuitBreaker(),
      upstreamClient: upstream,
      eventPublisher: new RecordingEventPublisher(),
      idempotencyTtlMs: 60000,
    });

    const firstFlight = useCase.execute({
      apiKey: 'sk-valid',
      capability: 'route-matrix',
      costUnits: 1,
      correlationId: 'corr-idem-1',
      idempotencyKey: 'idem-abc',
      payload: { trip: 1 },
    });

    await expect(
      useCase.execute({
        apiKey: 'sk-valid',
        capability: 'route-matrix',
        costUnits: 1,
        correlationId: 'corr-idem-2',
        idempotencyKey: 'idem-abc',
        payload: { trip: 1 },
      })
    ).rejects.toBeInstanceOf(IdempotencyConflictError);

    releaseUpstream();
    const firstResult = await firstFlight;
    expect(firstResult.idempotentReplay).toBe(false);

    const replayResult = await useCase.execute({
      apiKey: 'sk-valid',
      capability: 'route-matrix',
      costUnits: 1,
      correlationId: 'corr-idem-3',
      idempotencyKey: 'idem-abc',
      payload: { trip: 1 },
    });

    expect(replayResult.idempotentReplay).toBe(true);
    expect(replayResult.data).toEqual({ bookingId: 'bk-99' });
    expect(upstreamCount).toBe(1);
  });

  it('trips circuit breaker after threshold 5xx errors, emits CircuitOpened, and fails over to free tier', async () => {
    const publisher = new RecordingEventPublisher();
    const circuit = new InMemoryCircuitBreaker(2, 15000);
    const providerCalls: string[] = [];

    const upstream: UpstreamClientPort = {
      async invoke(provider, _req: UpstreamRequest): Promise<UpstreamResponse> {
        providerCalls.push(provider.id);
        if (provider.id === 'primary-maps-api') {
          return { statusCode: 503, latencyMs: 50, data: { error: 'overloaded' } };
        }
        return { statusCode: 200, latencyMs: 12, data: { ok: true, source: 'osm' } };
      },
    };

    const useCase = new RouteRequestUseCase({
      policyRepository: new InMemoryPolicyRepo(createTestTenant()),
      enforceQuota: new EnforceQuotaUseCase(new InMemoryQuotaGovernor(), new InMemoryQuotaGovernor()),
      idempotencyStore: new InMemoryIdempotencyStore(),
      circuitBreaker: circuit,
      upstreamClient: upstream,
      eventPublisher: publisher,
      idempotencyTtlMs: 60000,
    });

    // Request 1 & 2 hit primary (503) -> fallback, Request 2 trips circuit to OPEN
    await useCase.execute({
      apiKey: 'sk-valid',
      capability: 'route-matrix',
      costUnits: 1,
      correlationId: 'corr-cb-1',
      payload: {},
    });
    await useCase.execute({
      apiKey: 'sk-valid',
      capability: 'route-matrix',
      costUnits: 1,
      correlationId: 'corr-cb-2',
      payload: {},
    });

    // Request 3 sees circuit OPEN and skips primary completely
    const third = await useCase.execute({
      apiKey: 'sk-valid',
      capability: 'route-matrix',
      costUnits: 1,
      correlationId: 'corr-cb-3',
      payload: {},
    });

    expect(third.providerId).toBe('fallback-osm-free');
    expect(third.fallbackTriggered).toBe(true);
    expect(providerCalls).toEqual([
      'primary-maps-api',
      'fallback-osm-free',
      'primary-maps-api',
      'fallback-osm-free',
      'fallback-osm-free',
    ]);

    await new Promise((r) => setTimeout(r, 10));
    expect(publisher.events.some((e) => e.eventType === 'CircuitOpened')).toBe(true);
  });

  it('handles Redis outage according to failOpenOnRedisError policy (fail-closed vs fail-open)', async () => {
    const failingRedisGovernor: QuotaGovernorPort = {
      async acquireQuota(_input: QuotaAcquireInput): Promise<QuotaCheckResult> {
        throw new Error('ECONNREFUSED 127.0.0.1:6379');
      },
      async inspectUsage(): Promise<QuotaCheckResult> {
        throw new Error('ECONNREFUSED');
      },
    };

    const upstream: UpstreamClientPort = {
      async invoke(): Promise<UpstreamResponse> {
        return { statusCode: 200, latencyMs: 5, data: { ok: true } };
      },
    };

    const failClosedUseCase = new RouteRequestUseCase({
      policyRepository: new InMemoryPolicyRepo(createTestTenant({ failOpen: false })),
      enforceQuota: new EnforceQuotaUseCase(failingRedisGovernor, new InMemoryQuotaGovernor(undefined, true)),
      idempotencyStore: new InMemoryIdempotencyStore(),
      circuitBreaker: new InMemoryCircuitBreaker(),
      upstreamClient: upstream,
      eventPublisher: new RecordingEventPublisher(),
      idempotencyTtlMs: 60000,
    });

    await expect(
      failClosedUseCase.execute({
        apiKey: 'sk-valid',
        capability: 'route-matrix',
        costUnits: 1,
        correlationId: 'corr-closed',
        payload: {},
      })
    ).rejects.toBeInstanceOf(RedisUnavailableError);

    const failOpenUseCase = new RouteRequestUseCase({
      policyRepository: new InMemoryPolicyRepo(createTestTenant({ failOpen: true })),
      enforceQuota: new EnforceQuotaUseCase(failingRedisGovernor, new InMemoryQuotaGovernor(undefined, true)),
      idempotencyStore: new InMemoryIdempotencyStore(),
      circuitBreaker: new InMemoryCircuitBreaker(),
      upstreamClient: upstream,
      eventPublisher: new RecordingEventPublisher(),
      idempotencyTtlMs: 60000,
    });

    const degradedResponse = await failOpenUseCase.execute({
      apiKey: 'sk-valid',
      capability: 'route-matrix',
      costUnits: 1,
      correlationId: 'corr-open',
      payload: {},
    });

    expect(degradedResponse.degradedMode).toBe(true);
    expect(degradedResponse.statusCode).toBe(200);
  });

  it('returns real-time tenant quota snapshot via GetTenantQuotaStatusUseCase', async () => {
    const tenant = createTestTenant({ primaryLimit: 10 });
    const governor = new InMemoryQuotaGovernor();
    const circuit = new InMemoryCircuitBreaker();

    await governor.acquireQuota({
      scopeKey: 'quota:astra-sera-fleet:route-matrix:primary-maps-api',
      limit: 10,
      windowMs: 60000,
      costUnits: 3,
      requestId: 'r-1',
    });

    const statusUseCase = new GetTenantQuotaStatusUseCase(
      new InMemoryPolicyRepo(tenant),
      governor,
      circuit
    );

    const snapshot = await statusUseCase.execute('astra-sera-fleet');
    expect(snapshot?.policies[0]?.tiers[0]?.currentUsage).toBe(3);
    expect(snapshot?.policies[0]?.tiers[0]?.remaining).toBe(7);
  });
});
