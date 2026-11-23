import type { CircuitBreakerPort } from '../../domain/ports/CircuitBreakerPort.js';
import type { PolicyRepositoryPort } from '../../domain/ports/PolicyRepositoryPort.js';
import type { QuotaGovernorPort } from '../../domain/ports/QuotaGovernorPort.js';
import type { CircuitStatus } from '../../domain/value-objects/CircuitState.js';

export interface TenantQuotaSnapshot {
  readonly tenantId: string;
  readonly slug: string;
  readonly policies: readonly {
    readonly capability: string;
    readonly failOpenOnRedisError: boolean;
    readonly tiers: readonly {
      readonly providerId: string;
      readonly priorityOrder: number;
      readonly maxRequests: number;
      readonly windowMs: number;
      readonly currentUsage: number;
      readonly remaining: number;
      readonly circuitState: CircuitStatus;
    }[];
  }[];
}

export class GetTenantQuotaStatusUseCase {
  constructor(
    private readonly policyRepository: PolicyRepositoryPort,
    private readonly quotaGovernor: QuotaGovernorPort,
    private readonly circuitBreaker: CircuitBreakerPort
  ) {}

  async execute(tenantIdOrSlug: string): Promise<TenantQuotaSnapshot | null> {
    const tenant = await this.policyRepository.findTenantById(tenantIdOrSlug);
    if (!tenant) {
      return null;
    }

    const policies = await Promise.all(
      tenant.policies.map(async (policy) => {
        const tiers = await Promise.all(
          [...policy.tiers]
            .sort((a, b) => a.priorityOrder - b.priorityOrder)
            .map(async (tier) => {
              const scopeKey = `quota:${tenant.id}:${policy.capability}:${tier.provider.id}`;
              const usage = await this.quotaGovernor
                .inspectUsage(scopeKey, tier.maxRequests, tier.windowMs)
                .catch(() => ({
                  allowed: true,
                  remaining: tier.maxRequests,
                  resetAtMs: Date.now() + tier.windowMs,
                  currentUsage: 0,
                  degradedMode: true,
                }));

              const circuitState = await this.circuitBreaker
                .getState(tier.provider.id)
                .catch((): CircuitStatus => 'CLOSED');

              return {
                providerId: tier.provider.id,
                priorityOrder: tier.priorityOrder,
                maxRequests: tier.maxRequests,
                windowMs: tier.windowMs,
                currentUsage: usage.currentUsage,
                remaining: usage.remaining,
                circuitState,
              };
            })
        );

        return {
          capability: policy.capability,
          failOpenOnRedisError: policy.failOpenOnRedisError,
          tiers,
        };
      })
    );

    return {
      tenantId: tenant.id,
      slug: tenant.slug,
      policies,
    };
  }
}
