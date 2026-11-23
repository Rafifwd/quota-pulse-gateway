export type CircuitStatus = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitTransitionResult {
  readonly previousState: CircuitStatus;
  readonly currentState: CircuitStatus;
  readonly failureCount: number;
  readonly trippedToOpen: boolean;
  readonly cooldownMs: number;
}
