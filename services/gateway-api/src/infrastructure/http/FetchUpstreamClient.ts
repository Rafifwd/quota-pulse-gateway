import type { UpstreamProvider } from '../../domain/entities/TenantPolicy.js';
import type {
  UpstreamClientPort,
  UpstreamRequest,
  UpstreamResponse,
} from '../../domain/ports/UpstreamClientPort.js';

export class FetchUpstreamClient implements UpstreamClientPort {
  async invoke(provider: UpstreamProvider, request: UpstreamRequest): Promise<UpstreamResponse> {
    const startMs = Date.now();

    // Built-in deterministic simulated upstream for standalone local Docker smoke tests
    if (provider.baseUrl.startsWith('mock://')) {
      const latencyMs = Math.max(1, Date.now() - startMs);
      return {
        statusCode: 200,
        latencyMs,
        data: {
          simulated: true,
          provider: provider.id,
          tierType: provider.tierType,
          capability: request.capability,
          echo: request.payload,
        },
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), provider.timeoutMs);

    try {
      const response = await fetch(provider.baseUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-request-id': request.correlationId,
        },
        body: JSON.stringify({
          capability: request.capability,
          payload: request.payload,
        }),
        signal: controller.signal,
      });

      const latencyMs = Date.now() - startMs;
      const text = await response.text();
      let data: Record<string, unknown>;
      try {
        data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        data = { rawBody: text };
      }

      return {
        statusCode: response.status,
        latencyMs,
        data,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
