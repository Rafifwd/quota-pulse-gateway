import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { GetTenantQuotaStatusUseCase } from '../../../application/usecases/GetTenantQuotaStatusUseCase.js';
import { RouteRequestUseCase } from '../../../application/usecases/RouteRequestUseCase.js';
import {
  GatewayDomainError,
  QuotaExhaustedError,
  UnauthorizedTenantError,
} from '../../../domain/errors/GatewayErrors.js';

const ProxyRouteBodySchema = z.object({
  capability: z.string().min(1).max(64),
  costUnits: z.number().int().min(1).max(100).default(1),
  payload: z.record(z.unknown()),
});

export function registerProxyRoutes(
  app: FastifyInstance,
  routeRequestUseCase: RouteRequestUseCase,
  getTenantQuotaStatusUseCase: GetTenantQuotaStatusUseCase
): void {
  app.post('/v1/proxy/route', async (request: FastifyRequest, reply: FastifyReply) => {
    const apiKeyHeader = request.headers['x-api-key'];
    const apiKey = typeof apiKeyHeader === 'string' ? apiKeyHeader.trim() : '';
    if (!apiKey) {
      return sendProblem(reply, new UnauthorizedTenantError(), request.correlationId);
    }

    const parsedBody = ProxyRouteBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.status(422).send({
        type: 'https://quotapulse.dev/errors/validation-error',
        title: 'Unprocessable Entity',
        status: 422,
        detail: parsedBody.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        correlationId: request.correlationId,
      });
    }

    const idempotencyHeader = request.headers['x-idempotency-key'];
    const idempotencyKey =
      typeof idempotencyHeader === 'string' && idempotencyHeader.trim().length > 0
        ? idempotencyHeader.trim()
        : undefined;

    try {
      const result = await routeRequestUseCase.execute({
        apiKey,
        capability: parsedBody.data.capability,
        costUnits: parsedBody.data.costUnits,
        correlationId: request.correlationId,
        idempotencyKey,
        payload: parsedBody.data.payload,
      });

      reply
        .header('X-Quota-Remaining', String(result.remainingQuota))
        .header('X-Quota-Provider', result.providerId)
        .header('X-Quota-Fallback', String(result.fallbackTriggered))
        .header('X-Idempotent-Replay', String(result.idempotentReplay));

      return reply.status(result.statusCode).send({
        correlationId: result.correlationId,
        providerId: result.providerId,
        tierType: result.tierType,
        fallbackTriggered: result.fallbackTriggered,
        degradedMode: result.degradedMode,
        idempotentReplay: result.idempotentReplay,
        remainingQuota: result.remainingQuota,
        resetAtMs: result.resetAtMs,
        latencyMs: result.latencyMs,
        costUsd: result.costUsd,
        data: result.data,
      });
    } catch (error) {
      if (error instanceof GatewayDomainError) {
        return sendProblem(reply, error, request.correlationId);
      }
      request.log.error({ err: error, correlationId: request.correlationId }, 'Unhandled proxy error');
      return reply.status(500).send({
        type: 'https://quotapulse.dev/errors/internal-error',
        title: 'Internal Server Error',
        status: 500,
        detail: 'An unexpected error occurred while routing the request',
        correlationId: request.correlationId,
      });
    }
  });

  app.get<{ Params: { tenantId: string } }>(
    '/v1/quotas/:tenantId',
    async (request, reply) => {
      const snapshot = await getTenantQuotaStatusUseCase.execute(request.params.tenantId);
      if (!snapshot) {
        return reply.status(404).send({
          type: 'https://quotapulse.dev/errors/tenant-not-found',
          title: 'Not Found',
          status: 404,
          detail: `Tenant '${request.params.tenantId}' was not found`,
          correlationId: request.correlationId,
        });
      }
      return reply.status(200).send(snapshot);
    }
  );
}

function sendProblem(
  reply: FastifyReply,
  error: GatewayDomainError,
  correlationId: string
): FastifyReply {
  if (error instanceof QuotaExhaustedError) {
    const retryAfterSec = Math.max(1, Math.ceil((error.resetAtMs - Date.now()) / 1000));
    reply
      .header('Retry-After', String(retryAfterSec))
      .header('X-RateLimit-Limit', String(error.limit))
      .header('X-RateLimit-Remaining', String(error.remaining));
  }

  return reply.status(error.statusCode).send({
    type: `https://quotapulse.dev/errors/${error.code.toLowerCase().replace(/_/g, '-')}`,
    title: error.name,
    status: error.statusCode,
    detail: error.message,
    correlationId,
    ...(error.details ?? {}),
  });
}
