import type { Redis } from 'ioredis';
import type { QuotaAcquireInput, QuotaGovernorPort } from '../../domain/ports/QuotaGovernorPort.js';
import type { QuotaCheckResult } from '../../domain/value-objects/QuotaDecision.js';
import { INSPECT_SLIDING_WINDOW_LUA, SLIDING_WINDOW_QUOTA_LUA } from './luaScripts.js';

export class RedisQuotaGovernor implements QuotaGovernorPort {
  constructor(private readonly redis: Redis) {}

  async acquireQuota(input: QuotaAcquireInput): Promise<QuotaCheckResult> {
    const nowMs = Date.now();
    const raw = (await this.redis.eval(
      SLIDING_WINDOW_QUOTA_LUA,
      1,
      input.scopeKey,
      String(nowMs),
      String(input.windowMs),
      String(input.limit),
      String(input.costUnits),
      input.requestId
    )) as [number, number, number, number];

    return {
      allowed: Number(raw[0]) === 1,
      remaining: Number(raw[1]),
      resetAtMs: Number(raw[2]),
      currentUsage: Number(raw[3]),
      degradedMode: false,
    };
  }

  async inspectUsage(scopeKey: string, limit: number, windowMs: number): Promise<QuotaCheckResult> {
    const nowMs = Date.now();
    const raw = (await this.redis.eval(
      INSPECT_SLIDING_WINDOW_LUA,
      1,
      scopeKey,
      String(nowMs),
      String(windowMs),
      String(limit)
    )) as [number, number, number];

    const remaining = Number(raw[0]);
    return {
      allowed: remaining > 0,
      remaining,
      resetAtMs: Number(raw[1]),
      currentUsage: Number(raw[2]),
      degradedMode: false,
    };
  }
}
