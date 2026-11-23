import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import type {
  ProviderTierType,
  QuotaTierRule,
  RoutingPolicy,
  Tenant,
} from '../../domain/entities/TenantPolicy.js';
import type { PolicyRepositoryPort } from '../../domain/ports/PolicyRepositoryPort.js';

interface PolicyQueryRow {
  tenant_id: string;
  tenant_slug: string;
  tenant_name: string;
  tenant_active: boolean;
  policy_id: string;
  capability: string;
  fail_open_on_redis_error: boolean;
  allow_fallback_on_quota_exhausted: boolean;
  allow_fallback_on_circuit_open: boolean;
  provider_id: string;
  provider_name: string;
  base_url: string;
  tier_type: ProviderTierType;
  cost_per_unit_usd: string | number;
  timeout_ms: number;
  provider_enabled: boolean;
  priority_order: number;
  max_requests: number;
  window_ms: number;
}

export class PostgresPolicyRepository implements PolicyRepositoryPort {
  constructor(private readonly pool: Pool) {}

  private hashApiKey(apiKey: string): string {
    return createHash('sha256').update(apiKey).digest('hex');
  }

  async findTenantByApiKey(apiKey: string): Promise<Tenant | null> {
    const apiKeyHash = this.hashApiKey(apiKey);
    const result = await this.pool.query<PolicyQueryRow>(
      `
      SELECT
        t.id AS tenant_id,
        t.slug AS tenant_slug,
        t.name AS tenant_name,
        t.is_active AS tenant_active,
        rp.id AS policy_id,
        rp.capability,
        rp.fail_open_on_redis_error,
        rp.allow_fallback_on_quota_exhausted,
        rp.allow_fallback_on_circuit_open,
        up.id AS provider_id,
        up.name AS provider_name,
        up.base_url,
        up.tier_type,
        up.cost_per_unit_usd,
        up.timeout_ms,
        up.is_enabled AS provider_enabled,
        qt.priority_order,
        qt.max_requests,
        qt.window_ms
      FROM tenants t
      LEFT JOIN routing_policies rp ON rp.tenant_id = t.id
      LEFT JOIN quota_tiers qt ON qt.policy_id = rp.id
      LEFT JOIN upstream_providers up ON up.id = qt.provider_id
      WHERE t.api_key_hash = $1
      ORDER BY rp.capability, qt.priority_order ASC
      `,
      [apiKeyHash]
    );

    return this.hydrateTenant(result.rows);
  }

  async findTenantById(tenantIdOrSlug: string): Promise<Tenant | null> {
    const result = await this.pool.query<PolicyQueryRow>(
      `
      SELECT
        t.id AS tenant_id,
        t.slug AS tenant_slug,
        t.name AS tenant_name,
        t.is_active AS tenant_active,
        rp.id AS policy_id,
        rp.capability,
        rp.fail_open_on_redis_error,
        rp.allow_fallback_on_quota_exhausted,
        rp.allow_fallback_on_circuit_open,
        up.id AS provider_id,
        up.name AS provider_name,
        up.base_url,
        up.tier_type,
        up.cost_per_unit_usd,
        up.timeout_ms,
        up.is_enabled AS provider_enabled,
        qt.priority_order,
        qt.max_requests,
        qt.window_ms
      FROM tenants t
      LEFT JOIN routing_policies rp ON rp.tenant_id = t.id
      LEFT JOIN quota_tiers qt ON qt.policy_id = rp.id
      LEFT JOIN upstream_providers up ON up.id = qt.provider_id
      WHERE t.id::text = $1 OR t.slug = $1
      ORDER BY rp.capability, qt.priority_order ASC
      `,
      [tenantIdOrSlug]
    );

    return this.hydrateTenant(result.rows);
  }

  async findPolicy(tenantId: string, capability: string): Promise<RoutingPolicy | null> {
    const tenant = await this.findTenantById(tenantId);
    if (!tenant) {
      return null;
    }
    return tenant.policies.find((p) => p.capability === capability) ?? null;
  }

  private hydrateTenant(rows: PolicyQueryRow[]): Tenant | null {
    const first = rows[0];
    if (!first) {
      return null;
    }

    const policyMap = new Map<string, { policy: Omit<RoutingPolicy, 'tiers'>; tiers: QuotaTierRule[] }>();

    for (const row of rows) {
      if (!row.policy_id) continue;

      let entry = policyMap.get(row.policy_id);
      if (!entry) {
        entry = {
          policy: {
            id: row.policy_id,
            tenantId: row.tenant_id,
            capability: row.capability,
            failOpenOnRedisError: row.fail_open_on_redis_error,
            allowFallbackOnQuotaExhausted: row.allow_fallback_on_quota_exhausted,
            allowFallbackOnCircuitOpen: row.allow_fallback_on_circuit_open,
          },
          tiers: [],
        };
        policyMap.set(row.policy_id, entry);
      }

      if (row.provider_id) {
        entry.tiers.push({
          provider: {
            id: row.provider_id,
            name: row.provider_name,
            baseUrl: row.base_url,
            tierType: row.tier_type,
            costPerUnitUsd: Number(row.cost_per_unit_usd),
            timeoutMs: row.timeout_ms,
            isEnabled: row.provider_enabled,
          },
          priorityOrder: row.priority_order,
          maxRequests: row.max_requests,
          windowMs: row.window_ms,
        });
      }
    }

    return {
      id: first.tenant_id,
      slug: first.tenant_slug,
      name: first.tenant_name,
      isActive: first.tenant_active,
      policies: [...policyMap.values()].map((item) => ({
        ...item.policy,
        tiers: item.tiers,
      })),
    };
  }
}
