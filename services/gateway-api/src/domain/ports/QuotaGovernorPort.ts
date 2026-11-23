import type { QuotaCheckResult } from '../value-objects/QuotaDecision.js';

export interface QuotaAcquireInput {
  readonly scopeKey: string;
  readonly limit: number;
  readonly windowMs: number;
  readonly costUnits: number;
  readonly requestId: string;
}

export interface QuotaGovernorPort {
  acquireQuota(input: QuotaAcquireInput): Promise<QuotaCheckResult>;
  inspectUsage(scopeKey: string, limit: number, windowMs: number): Promise<QuotaCheckResult>;
}
