export class GatewayDomainError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class UnauthorizedTenantError extends GatewayDomainError {
  constructor(message = 'Missing or invalid X-Api-Key') {
    super('UNAUTHORIZED_TENANT', 401, message);
  }
}

export class PolicyNotFoundError extends GatewayDomainError {
  constructor(capability: string) {
    super('POLICY_NOT_FOUND', 404, `No routing policy configured for capability '${capability}'`);
  }
}

export class IdempotencyConflictError extends GatewayDomainError {
  constructor(key: string) {
    super(
      'IDEMPOTENCY_IN_PROGRESS',
      409,
      `Request with X-Idempotency-Key '${key}' is currently in flight`
    );
  }
}

export class QuotaExhaustedError extends GatewayDomainError {
  constructor(
    public readonly limit: number,
    public readonly remaining: number,
    public readonly resetAtMs: number,
    message = 'All configured quota tiers have been exhausted'
  ) {
    super('QUOTA_EXHAUSTED', 429, message, { limit, remaining, resetAtMs });
  }
}

export class UpstreamUnavailableError extends GatewayDomainError {
  constructor(message = 'All eligible upstream providers failed or timed out') {
    super('UPSTREAM_UNAVAILABLE', 502, message);
  }
}

export class RedisUnavailableError extends GatewayDomainError {
  constructor(message = 'Distributed quota store unavailable under fail-closed policy') {
    super('REDIS_UNAVAILABLE', 503, message);
  }
}
