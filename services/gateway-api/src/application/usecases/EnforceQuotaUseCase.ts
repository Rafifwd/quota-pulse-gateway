import { RedisUnavailableError } from '../../domain/errors/GatewayErrors.js';
import type { QuotaGovernorPort } from '../../domain/ports/QuotaGovernorPort.js';
import type { QuotaCheckResult } from '../../domain/value-objects/QuotaDecision.js';

export interface EnforceQuotaInput {
  readonly tenantId: string;
  readonly capability: string;
  readonly providerId: string;
  readonly limit: number;
  readonly windowMs: number;
  readonly costUnits: number;
  readonly requestId: string;
  readonly failOpenOnRedisError: boolean;
}

/**
 * Coordinates atomic quota acquisition and handles distributed store failure
 * according to the tenant's fail-open vs fail-closed resiliency policy.
 */
export class EnforceQuotaUseCase {
  constructor(
    private readonly primaryGovernor: QuotaGovernorPort,
    private readonly degradedLocalGovernor: QuotaGovernorPort
  ) {}

  async execute(input: EnforceQuotaInput): Promise<QuotaCheckResult> {
    const scopeKey = `quota:${input.tenantId}:${input.capability}:${input.providerId}`;

    try {
      return await this.primaryGovernor.acquireQuota({
        scopeKey,
        limit: input.limit,
        windowMs: input.windowMs,
        costUnits: input.costUnits,
        requestId: input.requestId,
      });
    } catch (error) {
      if (!input.failOpenOnRedisError) {
        const message = error instanceof Error ? error.message : 'Distributed quota store error';
        throw new RedisUnavailableError(
          `Quota enforcement aborted (fail-closed policy): ${message}`
        );
      }

      const fallbackResult = await this.degradedLocalGovernor.acquireQuota({
        scopeKey,
        limit: input.limit,
        windowMs: input.windowMs,
        costUnits: input.costUnits,
        requestId: input.requestId,
      });

      return {
        ...fallbackResult,
        degradedMode: true,
      };
    }
  }
}
