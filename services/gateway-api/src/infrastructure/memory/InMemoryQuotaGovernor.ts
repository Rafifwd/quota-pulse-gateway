import type { QuotaAcquireInput, QuotaGovernorPort } from '../../domain/ports/QuotaGovernorPort.js';
import type { QuotaCheckResult } from '../../domain/value-objects/QuotaDecision.js';

/**
 * Process-local atomic sliding-window governor backed by synchronous array mutations
 * (guaranteed atomic per JS event-loop tick) for degraded fail-open mode and unit/burst testing.
 */
export class InMemoryQuotaGovernor implements QuotaGovernorPort {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly nowProvider: () => number = () => Date.now(),
    private readonly degradedMode = false
  ) {}

  async acquireQuota(input: QuotaAcquireInput): Promise<QuotaCheckResult> {
    const now = this.nowProvider();
    const windowStart = now - input.windowMs;
    const entries = (this.buckets.get(input.scopeKey) ?? []).filter((ts) => ts > windowStart);

    if (entries.length + input.costUnits > input.limit) {
      this.buckets.set(input.scopeKey, entries);
      const oldest = entries[0] ?? now;
      return {
        allowed: false,
        remaining: Math.max(0, input.limit - entries.length),
        resetAtMs: oldest + input.windowMs,
        currentUsage: entries.length,
        degradedMode: this.degradedMode,
      };
    }

    for (let i = 0; i < input.costUnits; i++) {
      entries.push(now);
    }
    this.buckets.set(input.scopeKey, entries);

    const oldest = entries[0] ?? now;
    return {
      allowed: true,
      remaining: Math.max(0, input.limit - entries.length),
      resetAtMs: oldest + input.windowMs,
      currentUsage: entries.length,
      degradedMode: this.degradedMode,
    };
  }

  async inspectUsage(scopeKey: string, limit: number, windowMs: number): Promise<QuotaCheckResult> {
    const now = this.nowProvider();
    const windowStart = now - windowMs;
    const entries = (this.buckets.get(scopeKey) ?? []).filter((ts) => ts > windowStart);
    this.buckets.set(scopeKey, entries);
    const oldest = entries[0] ?? now;

    return {
      allowed: entries.length < limit,
      remaining: Math.max(0, limit - entries.length),
      resetAtMs: oldest + windowMs,
      currentUsage: entries.length,
      degradedMode: this.degradedMode,
    };
  }
}
