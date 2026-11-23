import type { FastifyInstance } from 'fastify';

export type ReadinessProbe = () => Promise<Record<string, 'up' | 'down'>>;

export function registerHealthRoutes(app: FastifyInstance, checkDependencies: ReadinessProbe): void {
  app.get('/health/live', async (_request, reply) => {
    return reply.status(200).send({
      status: 'ok',
      service: 'gateway-api',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/health/ready', async (_request, reply) => {
    const dependencies = await checkDependencies();
    const allUp = Object.values(dependencies).every((state) => state === 'up');
    const statusCode = allUp ? 200 : 503;

    return reply.status(statusCode).send({
      status: allUp ? 'ok' : 'unavailable',
      service: 'gateway-api',
      timestamp: new Date().toISOString(),
      dependencies,
    });
  });
}
