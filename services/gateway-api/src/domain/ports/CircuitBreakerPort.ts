import type { CircuitStatus, CircuitTransitionResult } from '../value-objects/CircuitState.js';

export interface CircuitBreakerPort {
  canExecute(providerId: string): Promise<{ allowed: boolean; state: CircuitStatus }>;
  recordSuccess(providerId: string): Promise<CircuitTransitionResult>;
  recordFailure(providerId: string): Promise<CircuitTransitionResult>;
  getState(providerId: string): Promise<CircuitStatus>;
}
