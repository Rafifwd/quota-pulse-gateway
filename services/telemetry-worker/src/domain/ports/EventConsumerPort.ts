export type RawMessageHandler = (rawMessage: string) => Promise<void>;

export interface EventConsumerPort {
  start(handler: RawMessageHandler): Promise<void>;
  stop(): Promise<void>;
}
