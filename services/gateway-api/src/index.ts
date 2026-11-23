import amqplib from 'amqplib';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { EnforceQuotaUseCase } from './application/usecases/EnforceQuotaUseCase.js';
import { GetTenantQuotaStatusUseCase } from './application/usecases/GetTenantQuotaStatusUseCase.js';
import { RouteRequestUseCase } from './application/usecases/RouteRequestUseCase.js';
import { loadGatewayConfig } from './config.js';
import type { EventPublisherPort } from './domain/ports/EventPublisherPort.js';
import { FetchUpstreamClient } from './infrastructure/http/FetchUpstreamClient.js';
import { InMemoryQuotaGovernor } from './infrastructure/memory/InMemoryQuotaGovernor.js';
import { RabbitMqEventPublisher } from './infrastructure/messaging/RabbitMqEventPublisher.js';
import { RedisStreamEventPublisher } from './infrastructure/messaging/RedisStreamEventPublisher.js';
import { PostgresPolicyRepository } from './infrastructure/postgres/PostgresPolicyRepository.js';
import { RedisCircuitBreaker } from './infrastructure/redis/RedisCircuitBreaker.js';
import { RedisIdempotencyStore } from './infrastructure/redis/RedisIdempotencyStore.js';
import { RedisQuotaGovernor } from './infrastructure/redis/RedisQuotaGovernor.js';
import { buildGatewayServer } from './interfaces/http/server.js';

async function bootstrap(): Promise<void> {
  const config = loadGatewayConfig();

  const pool = new Pool({ connectionString: config.postgresUrl });
  const redis = new Redis(config.redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: true,
  });
  await redis.connect();

  let amqpConnection: amqplib.ChannelModel | null = null;
  let amqpChannel: amqplib.Channel | null = null;
  let eventPublisher: EventPublisherPort;

  if (config.brokerDriver === 'rabbitmq') {
    amqpConnection = await amqplib.connect(config.rabbitmqUrl);
    amqpChannel = await amqpConnection.createChannel();
    await amqpChannel.assertExchange(config.rabbitmqExchange, 'topic', { durable: true });
    eventPublisher = new RabbitMqEventPublisher(amqpChannel, config.rabbitmqExchange);
  } else {
    eventPublisher = new RedisStreamEventPublisher(redis, config.redisStreamKey);
  }

  const policyRepository = new PostgresPolicyRepository(pool);
  const redisQuotaGovernor = new RedisQuotaGovernor(redis);
  const degradedLocalGovernor = new InMemoryQuotaGovernor(() => Date.now(), true);
  const enforceQuotaUseCase = new EnforceQuotaUseCase(redisQuotaGovernor, degradedLocalGovernor);
  const idempotencyStore = new RedisIdempotencyStore(redis);
  const circuitBreaker = new RedisCircuitBreaker(
    redis,
    config.circuitFailureThreshold,
    config.circuitCooldownMs
  );
  const upstreamClient = new FetchUpstreamClient();

  const routeRequestUseCase = new RouteRequestUseCase({
    policyRepository,
    enforceQuota: enforceQuotaUseCase,
    idempotencyStore,
    circuitBreaker,
    upstreamClient,
    eventPublisher,
    idempotencyTtlMs: config.idempotencyTtlMs,
    onPublishError: (err, event) => {
      app.log.warn(
        { err, eventId: event.eventId, correlationId: event.correlationId },
        'Async telemetry publish failed'
      );
    },
  });

  const getTenantQuotaStatusUseCase = new GetTenantQuotaStatusUseCase(
    policyRepository,
    redisQuotaGovernor,
    circuitBreaker
  );

  const app = buildGatewayServer({
    routeRequestUseCase,
    getTenantQuotaStatusUseCase,
    logLevel: config.logLevel,
    checkDependencies: async () => {
      const [pgState, redisState] = await Promise.all([
        pool
          .query('SELECT 1')
          .then(() => 'up' as const)
          .catch(() => 'down' as const),
        redis
          .ping()
          .then(() => 'up' as const)
          .catch(() => 'down' as const),
      ]);

      const brokerState =
        config.brokerDriver === 'rabbitmq'
          ? amqpChannel
            ? ('up' as const)
            : ('down' as const)
          : redisState;

      return {
        postgres: pgState,
        redis: redisState,
        broker: brokerState,
      };
    },
  });

  await app.listen({ port: config.port, host: config.host });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Graceful shutdown initiated');
    await app.close();
    await amqpChannel?.close().catch(() => undefined);
    await amqpConnection?.close().catch(() => undefined);
    await redis.quit().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void bootstrap().catch((err: unknown) => {
  console.error('Failed to start gateway-api:', err);
  process.exit(1);
});
