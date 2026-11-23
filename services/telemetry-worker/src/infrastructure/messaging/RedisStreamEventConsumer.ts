import type { Redis } from 'ioredis';
import type { EventConsumerPort, RawMessageHandler } from '../../domain/ports/EventConsumerPort.js';

export interface RedisStreamConsumerConfig {
  readonly streamKey: string;
  readonly consumerGroup: string;
  readonly consumerName: string;
  readonly batchSize: number;
  readonly blockMs: number;
}

export class RedisStreamEventConsumer implements EventConsumerPort {
  private running = false;
  private loopPromise: Promise<void> | null = null;

  constructor(
    private readonly redis: Redis,
    private readonly config: RedisStreamConsumerConfig
  ) {}

  async start(handler: RawMessageHandler): Promise<void> {
    try {
      await this.redis.xgroup(
        'CREATE',
        this.config.streamKey,
        this.config.consumerGroup,
        '0',
        'MKSTREAM'
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      if (!msg.includes('BUSYGROUP')) {
        throw error;
      }
    }

    this.running = true;
    this.loopPromise = this.pollLoop(handler);
  }

  private async pollLoop(handler: RawMessageHandler): Promise<void> {
    while (this.running) {
      try {
        const response = (await this.redis.xreadgroup(
          'GROUP',
          this.config.consumerGroup,
          this.config.consumerName,
          'COUNT',
          this.config.batchSize,
          'BLOCK',
          this.config.blockMs,
          'STREAMS',
          this.config.streamKey,
          '>'
        )) as Array<[string, Array<[string, string[]]>]> | null;

        if (!response) continue;

        for (const [, entries] of response) {
          for (const [entryId, fields] of entries) {
            const payloadIndex = fields.findIndex((f) => f === 'payload');
            const rawPayload = payloadIndex >= 0 ? fields[payloadIndex + 1] : undefined;
            if (rawPayload) {
              await handler(rawPayload);
            }
            await this.redis.xack(this.config.streamKey, this.config.consumerGroup, entryId);
          }
        }
      } catch (error) {
        if (!this.running) break;
        console.error('RedisStreamEventConsumer poll error:', error);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loopPromise;
  }
}
