import type { CachedIdempotentResponse, IdempotencyRecord } from '../value-objects/QuotaDecision.js';

export type IdempotencyAcquireResult =
  | { readonly acquired: true }
  | { readonly acquired: false; readonly existing: IdempotencyRecord };

export interface IdempotencyStorePort {
  tryAcquireLock(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string,
    ttlMs: number
  ): Promise<IdempotencyAcquireResult>;

  saveCompletedResponse(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string,
    response: CachedIdempotentResponse,
    ttlMs: number
  ): Promise<void>;

  releaseLock(tenantId: string, idempotencyKey: string): Promise<void>;
}
