import Fastify, { type FastifyInstance } from 'fastify';
import { GetTenantQuotaStatusUseCase } from '../../application/usecases/GetTenantQuotaStatusUseCase.js';
import { RouteRequestUseCase } from '../../application/usecases/RouteRequestUseCase.js';
import { registerHealthRoutes, type ReadinessProbe } from './controllers/HealthController.js';
import { registerProxyRoutes } from './controllers/ProxyController.js';
import { registerCorrelationIdHook } from './middlewares/correlationId.js';

export interface GatewayServerDeps {
  readonly routeRequestUseCase: RouteRequestUseCase;
  readonly getTenantQuotaStatusUseCase: GetTenantQuotaStatusUseCase;
  readonly checkDependencies: ReadinessProbe;
  readonly logLevel?: string;
}

export function buildGatewayServer(deps: GatewayServerDeps): FastifyInstance {
  const app = Fastify({
    logger: deps.logLevel ? { level: deps.logLevel } : false,
  });

  registerCorrelationIdHook(app);
  registerHealthRoutes(app, deps.checkDependencies);
  registerProxyRoutes(app, deps.routeRequestUseCase, deps.getTenantQuotaStatusUseCase);

  return app;
}
