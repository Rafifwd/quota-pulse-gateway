export interface QuotaCheckResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly resetAtMs: number;
  readonly currentUsage: number;
  readonly degradedMode: boolean;
}

export interface CachedIdempotentResponse {
  readonly statusCode: number;
  readonly providerId: string;
  readonly tierType: 'PAID_PRIMARY' | 'FREE_FALLBACK' | 'SECONDARY';
  readonly fallbackTriggered: boolean;
  readonly degradedMode: boolean;
  readonly latencyMs: number;
  readonly costUsd: number;
  readonly remainingQuota: number;
  readonly resetAtMs: number;
  readonly data: Record<string, unknown>;
}

export type IdempotencyRecord =
  | {
      readonly status: 'IN_PROGRESS';
      readonly correlationId: string;
      readonly startedAtMs: number;
    }
  | {
      readonly status: 'COMPLETED';
      readonly correlationId: string;
      readonly completedAtMs: number;
      readonly response: CachedIdempotentResponse;
    };
