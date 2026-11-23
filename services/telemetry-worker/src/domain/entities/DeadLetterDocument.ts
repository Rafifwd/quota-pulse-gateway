export interface DeadLetterDocument {
  readonly eventId: string;
  readonly rawMessage: string;
  readonly errorReason: string;
  readonly retryCount: number;
  readonly correlationId: string | null;
  readonly failedAt: Date;
}
