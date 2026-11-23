import type { Redis } from 'ioredis';
import type {
  IdempotencyAcquireResult,
  IdempotencyStorePort,
} from '../../domain/ports/IdempotencyStorePort.js';
import type {
  CachedIdempotentResponse,
  IdempotencyRecord,
} from '../../domain/value-objects/QuotaDecision.js';

export class RedisIdempotencyStore implements IdempotencyStorePort {
  constructor(private readonly redis: Redis) {}

  private buildKey(tenantId: string, idempotencyKey: string): string {
    return `idemp:${tenantId}:${idempotencyKey}`;
  }

  async tryAcquireLock(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string,
    ttlMs: number
  ): Promise<IdempotencyAcquireResult> {
    const key = this.buildKey(tenantId, idempotencyKey);
    const inProgressRecord: IdempotencyRecord = {
      status: 'IN_PROGRESS',
      correlationId,
      startedAtMs: Date.now(),
    };

    const setResult = await this.redis.set(key, JSON.stringify(inProgressRecord), 'PX', ttlMs, 'NX');
    if (setResult === 'OK') {
      return { acquired: true };
    }

    const rawExisting = await this.redis.get(key);
    if (!rawExisting) {
      const retrySet = await this.redis.set(
        key,
        JSON.stringify(inProgressRecord),
        'PX',
        ttlMs,
        'NX'
      );
      if (retrySet === 'OK') {
        return { acquired: true };
      }
      return { acquired: false, existing: inProgressRecord };
    }

    return {
      acquired: false,
      existing: JSON.parse(rawExisting) as IdempotencyRecord,
    };
  }

  async saveCompletedResponse(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string,
    response: CachedIdempotentResponse,
    ttlMs: number
  ): Promise<void> {
    const key = this.buildKey(tenantId, idempotencyKey);
    const completed: IdempotencyRecord = {
      status: 'COMPLETED',
      correlationId,
      completedAtMs: Date.now(),
      response,
    };
    await this.redis.set(key, JSON.stringify(completed), 'PX', ttlMs);
  }

  async releaseLock(tenantId: string, idempotencyKey: string): Promise<void> {
    await this.redis.del(this.buildKey(tenantId, idempotencyKey));
  }
}
