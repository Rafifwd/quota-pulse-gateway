export type ProviderTierType = 'PAID_PRIMARY' | 'FREE_FALLBACK' | 'SECONDARY';

export interface UpstreamProvider {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly tierType: ProviderTierType;
  readonly costPerUnitUsd: number;
  readonly timeoutMs: number;
  readonly isEnabled: boolean;
}

export interface QuotaTierRule {
  readonly provider: UpstreamProvider;
  readonly priorityOrder: number;
  readonly maxRequests: number;
  readonly windowMs: number;
}

export interface RoutingPolicy {
  readonly id: string;
  readonly tenantId: string;
  readonly capability: string;
  readonly failOpenOnRedisError: boolean;
  readonly allowFallbackOnQuotaExhausted: boolean;
  readonly allowFallbackOnCircuitOpen: boolean;
  readonly tiers: readonly QuotaTierRule[];
}

export interface Tenant {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly policies: readonly RoutingPolicy[];
}
