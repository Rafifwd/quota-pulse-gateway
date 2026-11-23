import type { RoutingPolicy, Tenant } from '../entities/TenantPolicy.js';

export interface PolicyRepositoryPort {
  findTenantByApiKey(apiKey: string): Promise<Tenant | null>;
  findTenantById(tenantId: string): Promise<Tenant | null>;
  findPolicy(tenantId: string, capability: string): Promise<RoutingPolicy | null>;
}
