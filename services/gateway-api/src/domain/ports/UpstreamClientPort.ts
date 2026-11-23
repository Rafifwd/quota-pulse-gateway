import type { UpstreamProvider } from '../entities/TenantPolicy.js';

export interface UpstreamRequest {
  readonly capability: string;
  readonly correlationId: string;
  readonly payload: Record<string, unknown>;
}

export interface UpstreamResponse {
  readonly statusCode: number;
  readonly latencyMs: number;
  readonly data: Record<string, unknown>;
}

export interface UpstreamClientPort {
  invoke(provider: UpstreamProvider, request: UpstreamRequest): Promise<UpstreamResponse>;
}
