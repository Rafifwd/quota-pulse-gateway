import amqplib from 'amqplib';
import type { EventConsumerPort, RawMessageHandler } from '../../domain/ports/EventConsumerPort.js';

export interface RabbitMqConsumerConfig {
  readonly url: string;
  readonly exchange: string;
  readonly queue: string;
  readonly dlx: string;
  readonly dlq: string;
  readonly prefetchCount: number;
}

export class RabbitMqEventConsumer implements EventConsumerPort {
  private connection: amqplib.ChannelModel | null = null;
  private channel: amqplib.Channel | null = null;
  private consumerTag: string | null = null;

  constructor(private readonly config: RabbitMqConsumerConfig) {}

  async start(handler: RawMessageHandler): Promise<void> {
    this.connection = await amqplib.connect(this.config.url);
    this.channel = await this.connection.createChannel();
    await this.channel.prefetch(this.config.prefetchCount);

    await this.channel.assertExchange(this.config.dlx, 'fanout', { durable: true });
    await this.channel.assertQueue(this.config.dlq, { durable: true });
    await this.channel.bindQueue(this.config.dlq, this.config.dlx, '');

    await this.channel.assertExchange(this.config.exchange, 'topic', { durable: true });
    await this.channel.assertQueue(this.config.queue, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': this.config.dlx,
      },
    });
    await this.channel.bindQueue(this.config.queue, this.config.exchange, 'telemetry.#');

    const consumeResult = await this.channel.consume(
      this.config.queue,
      async (msg) => {
        if (!msg || !this.channel) return;
        const raw = msg.content.toString('utf-8');
        try {
          await handler(raw);
          this.channel.ack(msg);
        } catch {
          // Route to RabbitMQ Dead-Letter Exchange on unrecoverable processing error
          this.channel.nack(msg, false, false);
        }
      },
      { noAck: false }
    );

    this.consumerTag = consumeResult.consumerTag;
  }

  async stop(): Promise<void> {
    if (this.channel && this.consumerTag) {
      await this.channel.cancel(this.consumerTag).catch(() => undefined);
    }
    await this.channel?.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
  }
}
