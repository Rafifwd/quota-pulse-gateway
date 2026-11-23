import { EnforceQuotaUseCase } from '../services/gateway-api/src/application/usecases/EnforceQuotaUseCase.js';
import { GetTenantQuotaStatusUseCase } from '../services/gateway-api/src/application/usecases/GetTenantQuotaStatusUseCase.js';
import { RouteRequestUseCase } from '../services/gateway-api/src/application/usecases/RouteRequestUseCase.js';
import type { EventEnvelope } from '../services/gateway-api/src/domain/entities/TelemetryEvent.js';
import type { RoutingPolicy, Tenant } from '../services/gateway-api/src/domain/entities/TenantPolicy.js';
import type { CircuitBreakerPort } from '../services/gateway-api/src/domain/ports/CircuitBreakerPort.js';
import type { EventPublisherPort } from '../services/gateway-api/src/domain/ports/EventPublisherPort.js';
import type {
  IdempotencyAcquireResult,
  IdempotencyStorePort,
} from '../services/gateway-api/src/domain/ports/IdempotencyStorePort.js';
import type { PolicyRepositoryPort } from '../services/gateway-api/src/domain/ports/PolicyRepositoryPort.js';
import type { UpstreamClientPort } from '../services/gateway-api/src/domain/ports/UpstreamClientPort.js';
import type { CircuitStatus, CircuitTransitionResult } from '../services/gateway-api/src/domain/value-objects/CircuitState.js';
import type {
  CachedIdempotentResponse,
  IdempotencyRecord,
} from '../services/gateway-api/src/domain/value-objects/QuotaDecision.js';
import { InMemoryQuotaGovernor } from '../services/gateway-api/src/infrastructure/memory/InMemoryQuotaGovernor.js';
import { buildGatewayServer } from '../services/gateway-api/src/interfaces/http/server.js';

class LocalIdempotency implements IdempotencyStorePort {
  private readonly store = new Map<string, IdempotencyRecord>();
  async tryAcquireLock(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string
  ): Promise<IdempotencyAcquireResult> {
    const k = `${tenantId}:${idempotencyKey}`;
    const found = this.store.get(k);
    if (found) return { acquired: false, existing: found };
    this.store.set(k, { status: 'IN_PROGRESS', correlationId, startedAtMs: Date.now() });
    return { acquired: true };
  }
  async saveCompletedResponse(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string,
    response: CachedIdempotentResponse
  ): Promise<void> {
    this.store.set(`${tenantId}:${idempotencyKey}`, {
      status: 'COMPLETED',
      correlationId,
      completedAtMs: Date.now(),
      response,
    });
  }
  async releaseLock(tenantId: string, idempotencyKey: string): Promise<void> {
    this.store.delete(`${tenantId}:${idempotencyKey}`);
  }
}

class LocalCircuitBreaker implements CircuitBreakerPort {
  async canExecute(): Promise<{ allowed: boolean; state: CircuitStatus }> {
    return { allowed: true, state: 'CLOSED' };
  }
  async recordSuccess(): Promise<CircuitTransitionResult> {
    return {
      previousState: 'CLOSED',
      currentState: 'CLOSED',
      failureCount: 0,
      trippedToOpen: false,
      cooldownMs: 15000,
    };
  }
  async recordFailure(): Promise<CircuitTransitionResult> {
    return {
      previousState: 'CLOSED',
      currentState: 'CLOSED',
      failureCount: 0,
      trippedToOpen: false,
      cooldownMs: 15000,
    };
  }
  async getState(): Promise<CircuitStatus> {
    return 'CLOSED';
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx] ?? 0;
}

async function main(): Promise<void> {
  const totalRequests = 100;
  const primaryLimit = 10;

  const tenant: Tenant = {
    id: 'astra-sera-fleet',
    slug: 'astra-sera-fleet',
    name: 'Astra SERA Fleet',
    isActive: true,
    policies: [
      {
        id: 'pol-1',
        tenantId: 'astra-sera-fleet',
        capability: 'route-matrix',
        failOpenOnRedisError: false,
        allowFallbackOnQuotaExhausted: true,
        allowFallbackOnCircuitOpen: true,
        tiers: [
          {
            provider: {
              id: 'primary-maps-api',
              name: 'Primary Paid Maps API',
              baseUrl: 'mock://primary',
              tierType: 'PAID_PRIMARY',
              costPerUnitUsd: 0.005,
              timeoutMs: 2000,
              isEnabled: true,
            },
            priorityOrder: 1,
            maxRequests: primaryLimit,
            windowMs: 60000,
          },
          {
            provider: {
              id: 'fallback-osm-free',
              name: 'Fallback Free OSM Router',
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
        ],
      },
    ],
  };

  const policyRepo: PolicyRepositoryPort = {
    async findTenantByApiKey(key) {
      return key === 'sk-astra-sera-dev-001' ? tenant : null;
    },
    async findTenantById() {
      return tenant;
    },
    async findPolicy(_tid, cap): Promise<RoutingPolicy | null> {
      return tenant.policies.find((p) => p.capability === cap) ?? null;
    },
  };

  const events: EventEnvelope[] = [];
  const publisher: EventPublisherPort = {
    async publish(event) {
      events.push(event);
    },
  };

  const upstreamClient: UpstreamClientPort = {
    async invoke(provider) {
      return {
        statusCode: 200,
        latencyMs: 2,
        data: { provider: provider.id, ok: true },
      };
    },
  };

  const governor = new InMemoryQuotaGovernor();
  const circuitBreaker = new LocalCircuitBreaker();
  const routeRequestUseCase = new RouteRequestUseCase({
    policyRepository: policyRepo,
    enforceQuota: new EnforceQuotaUseCase(governor, new InMemoryQuotaGovernor(undefined, true)),
    idempotencyStore: new LocalIdempotency(),
    circuitBreaker,
    upstreamClient,
    eventPublisher: publisher,
    idempotencyTtlMs: 60000,
  });

  const app = buildGatewayServer({
    routeRequestUseCase,
    getTenantQuotaStatusUseCase: new GetTenantQuotaStatusUseCase(
      policyRepo,
      governor,
      circuitBreaker
    ),
    checkDependencies: async () => ({ postgres: 'up', redis: 'up', broker: 'up' }),
  });

  const latenciesMs: number[] = [];
  let primaryCount = 0;
  let fallbackCount = 0;
  let otherStatusCount = 0;

  await Promise.all(
    Array.from({ length: totalRequests }, async (_, idx) => {
      const start = performance.now();
      const res = await app.inject({
        method: 'POST',
        url: '/v1/proxy/route',
        headers: {
          'x-api-key': 'sk-astra-sera-dev-001',
          'x-request-id': `cli-burst-${idx}`,
        },
        payload: {
          capability: 'route-matrix',
          costUnits: 1,
          payload: { origin: '-6.2088,106.8456', destination: '-6.9175,107.6191' },
        },
      });
      latenciesMs.push(Number((performance.now() - start).toFixed(2)));

      if (res.statusCode === 200) {
        const body = res.json<{ providerId: string }>();
        if (body.providerId === 'primary-maps-api') primaryCount++;
        else if (body.providerId === 'fallback-osm-free') fallbackCount++;
      } else {
        otherStatusCount++;
      }
    })
  );

  await app.close();

  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const quotaLeak = Math.max(0, primaryCount - primaryLimit);

  console.log('\n=== QuotaPulse 100-Request Parallel Burst Verification Scorecard ===');
  console.table([
    {
      Metric: 'Total Concurrent Requests',
      Value: totalRequests,
    },
    {
      Metric: 'Primary Quota Cap (req/min)',
      Value: primaryLimit,
    },
    {
      Metric: 'Routed to Primary (PAID_PRIMARY)',
      Value: primaryCount,
    },
    {
      Metric: 'Deterministic Failover (FREE_FALLBACK)',
      Value: fallbackCount,
    },
    {
      Metric: 'Unexpected Failures',
      Value: otherStatusCount,
    },
    {
      Metric: 'Quota Leak Count',
      Value: quotaLeak,
    },
    {
      Metric: 'Published Telemetry Events',
      Value: events.length,
    },
    {
      Metric: 'HTTP Latency p50 / p95 / p99 (ms)',
      Value: `${percentile(sorted, 50)} / ${percentile(sorted, 95)} / ${percentile(sorted, 99)}`,
    },
  ]);

  if (primaryCount !== primaryLimit || fallbackCount !== totalRequests - primaryLimit || quotaLeak > 0) {
    console.error('Burst verification assertion failed!');
    process.exit(1);
  }
}

void main();
