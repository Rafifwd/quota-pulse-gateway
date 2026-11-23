import { hostname } from 'node:os';
import { Redis } from 'ioredis';
import { MongoClient } from 'mongodb';
import { ProcessTelemetryEventUseCase } from './application/usecases/ProcessTelemetryEventUseCase.js';
import { loadWorkerConfig } from './config.js';
import type { EventConsumerPort } from './domain/ports/EventConsumerPort.js';
import { WorkerHealthServer } from './infrastructure/http/HealthServer.js';
import { RabbitMqEventConsumer } from './infrastructure/messaging/RabbitMqEventConsumer.js';
import { RedisStreamEventConsumer } from './infrastructure/messaging/RedisStreamEventConsumer.js';
import { MongoAuditLogRepository } from './infrastructure/mongodb/MongoAuditLogRepository.js';
import { MongoDeadLetterRepository } from './infrastructure/mongodb/MongoDeadLetterRepository.js';

async function bootstrap(): Promise<void> {
  const config = loadWorkerConfig();

  const mongoClient = new MongoClient(config.mongoUrl);
  await mongoClient.connect();
  const db = mongoClient.db(config.mongoDbName);

  const auditRepo = new MongoAuditLogRepository(db);
  const deadLetterRepo = new MongoDeadLetterRepository(db);
  await Promise.all([auditRepo.ensureIndexes(), deadLetterRepo.ensureIndexes()]);

  const processUseCase = new ProcessTelemetryEventUseCase(auditRepo, deadLetterRepo, {
    maxRetries: config.maxRetries,
    baseBackoffMs: config.baseBackoffMs,
    eventTtlDays: config.eventTtlDays,
  });

  let redis: Redis | null = null;
  let consumer: EventConsumerPort;

  if (config.brokerDriver === 'rabbitmq') {
    consumer = new RabbitMqEventConsumer({
      url: config.rabbitmqUrl,
      exchange: config.rabbitmqExchange,
      queue: config.rabbitmqQueue,
      dlx: config.rabbitmqDlx,
      dlq: config.rabbitmqDlq,
      prefetchCount: config.prefetchCount,
    });
  } else {
    redis = new Redis(config.redisUrl, { lazyConnect: true });
    await redis.connect();
    consumer = new RedisStreamEventConsumer(redis, {
      streamKey: config.redisStreamKey,
      consumerGroup: config.redisConsumerGroup,
      consumerName: `worker-${hostname()}-${process.pid}`,
      batchSize: config.prefetchCount,
      blockMs: 2000,
    });
  }

  await consumer.start(async (rawMessage) => {
    const outcome = await processUseCase.executeRaw(rawMessage);
    console.info(
      JSON.stringify({
        level: 'info',
        service: 'telemetry-worker',
        ...outcome,
      })
    );
  });

  const healthServer = new WorkerHealthServer(config.healthPort, async () => {
    const mongoState = await db
      .command({ ping: 1 })
      .then(() => 'up' as const)
      .catch(() => 'down' as const);
    return { mongodb: mongoState };
  });
  await healthServer.start();

  const shutdown = async (signal: string): Promise<void> => {
    console.info(`telemetry-worker shutting down on ${signal}`);
    await consumer.stop().catch(() => undefined);
    await healthServer.stop().catch(() => undefined);
    await redis?.quit().catch(() => undefined);
    await mongoClient.close().catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void bootstrap().catch((err: unknown) => {
  console.error('Failed to start telemetry-worker:', err);
  process.exit(1);
});
