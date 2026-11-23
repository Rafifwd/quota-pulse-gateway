export interface GatewayConfig {
  readonly port: number;
  readonly host: string;
  readonly logLevel: string;
  readonly postgresUrl: string;
  readonly redisUrl: string;
  readonly brokerDriver: 'rabbitmq' | 'redis-streams';
  readonly rabbitmqUrl: string;
  readonly rabbitmqExchange: string;
  readonly redisStreamKey: string;
  readonly circuitFailureThreshold: number;
  readonly circuitCooldownMs: number;
  readonly idempotencyTtlMs: number;
}

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const brokerDriver = env.BROKER_DRIVER === 'redis-streams' ? 'redis-streams' : 'rabbitmq';

  return {
    port: Number(env.GATEWAY_PORT ?? 8080),
    host: env.GATEWAY_HOST ?? '0.0.0.0',
    logLevel: env.LOG_LEVEL ?? 'info',
    postgresUrl:
      env.POSTGRES_URL ?? 'postgresql://quotapulse:quotapulse_dev@localhost:5432/quotapulse',
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    brokerDriver,
    rabbitmqUrl: env.RABBITMQ_URL ?? 'amqp://quotapulse:quotapulse_dev@localhost:5672',
    rabbitmqExchange: env.RABBITMQ_EXCHANGE ?? 'quotapulse.events',
    redisStreamKey: env.REDIS_STREAM_KEY ?? 'quotapulse:events:stream',
    circuitFailureThreshold: Number(env.CIRCUIT_FAILURE_THRESHOLD ?? 5),
    circuitCooldownMs: Number(env.CIRCUIT_COOLDOWN_MS ?? 15000),
    idempotencyTtlMs: Number(env.IDEMPOTENCY_TTL_MS ?? 60000),
  };
}
