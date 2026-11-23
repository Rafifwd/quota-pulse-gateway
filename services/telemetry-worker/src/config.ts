export interface WorkerConfig {
  readonly healthPort: number;
  readonly mongoUrl: string;
  readonly mongoDbName: string;
  readonly brokerDriver: 'rabbitmq' | 'redis-streams';
  readonly rabbitmqUrl: string;
  readonly rabbitmqExchange: string;
  readonly rabbitmqQueue: string;
  readonly rabbitmqDlx: string;
  readonly rabbitmqDlq: string;
  readonly redisUrl: string;
  readonly redisStreamKey: string;
  readonly redisConsumerGroup: string;
  readonly prefetchCount: number;
  readonly maxRetries: number;
  readonly baseBackoffMs: number;
  readonly eventTtlDays: number;
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const brokerDriver = env.BROKER_DRIVER === 'redis-streams' ? 'redis-streams' : 'rabbitmq';

  return {
    healthPort: Number(env.WORKER_HEALTH_PORT ?? 8081),
    mongoUrl: env.MONGO_URL ?? 'mongodb://localhost:27017',
    mongoDbName: env.MONGO_DB_NAME ?? 'quotapulse_audit',
    brokerDriver,
    rabbitmqUrl: env.RABBITMQ_URL ?? 'amqp://quotapulse:quotapulse_dev@localhost:5672',
    rabbitmqExchange: env.RABBITMQ_EXCHANGE ?? 'quotapulse.events',
    rabbitmqQueue: env.RABBITMQ_QUEUE ?? 'telemetry.audit.queue',
    rabbitmqDlx: env.RABBITMQ_DLX ?? 'quotapulse.dlx',
    rabbitmqDlq: env.RABBITMQ_DLQ ?? 'telemetry.audit.dlq',
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    redisStreamKey: env.REDIS_STREAM_KEY ?? 'quotapulse:events:stream',
    redisConsumerGroup: env.REDIS_CONSUMER_GROUP ?? 'telemetry-workers',
    prefetchCount: Number(env.WORKER_PREFETCH_COUNT ?? 20),
    maxRetries: Number(env.WORKER_MAX_RETRIES ?? 3),
    baseBackoffMs: Number(env.WORKER_BASE_BACKOFF_MS ?? 250),
    eventTtlDays: Number(env.EVENT_TTL_DAYS ?? 30),
  };
}
