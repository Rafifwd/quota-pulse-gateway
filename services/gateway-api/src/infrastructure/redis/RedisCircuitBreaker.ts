import type { Redis } from 'ioredis';
import type { CircuitBreakerPort } from '../../domain/ports/CircuitBreakerPort.js';
import type { CircuitStatus, CircuitTransitionResult } from '../../domain/value-objects/CircuitState.js';
import {
  CIRCUIT_CAN_EXECUTE_LUA,
  CIRCUIT_RECORD_FAILURE_LUA,
  CIRCUIT_RECORD_SUCCESS_LUA,
} from './luaScripts.js';

export class RedisCircuitBreaker implements CircuitBreakerPort {
  constructor(
    private readonly redis: Redis,
    private readonly failureThreshold: number,
    private readonly cooldownMs: number
  ) {}

  private buildKey(providerId: string): string {
    return `cb:${providerId}`;
  }

  async canExecute(providerId: string): Promise<{ allowed: boolean; state: CircuitStatus }> {
    const raw = (await this.redis.eval(
      CIRCUIT_CAN_EXECUTE_LUA,
      1,
      this.buildKey(providerId),
      String(Date.now()),
      String(this.cooldownMs)
    )) as [number, CircuitStatus];

    return {
      allowed: Number(raw[0]) === 1,
      state: raw[1],
    };
  }

  async recordSuccess(providerId: string): Promise<CircuitTransitionResult> {
    const raw = (await this.redis.eval(
      CIRCUIT_RECORD_SUCCESS_LUA,
      1,
      this.buildKey(providerId)
    )) as [CircuitStatus, CircuitStatus, number, number];

    return {
      previousState: raw[0],
      currentState: raw[1],
      failureCount: Number(raw[2]),
      trippedToOpen: false,
      cooldownMs: this.cooldownMs,
    };
  }

  async recordFailure(providerId: string): Promise<CircuitTransitionResult> {
    const raw = (await this.redis.eval(
      CIRCUIT_RECORD_FAILURE_LUA,
      1,
      this.buildKey(providerId),
      String(Date.now()),
      String(this.failureThreshold),
      String(this.cooldownMs)
    )) as [CircuitStatus, CircuitStatus, number, number];

    return {
      previousState: raw[0],
      currentState: raw[1],
      failureCount: Number(raw[2]),
      trippedToOpen: Number(raw[3]) === 1,
      cooldownMs: this.cooldownMs,
    };
  }

  async getState(providerId: string): Promise<CircuitStatus> {
    const state = await this.redis.hget(this.buildKey(providerId), 'state');
    if (state === 'OPEN' || state === 'HALF_OPEN' || state === 'CLOSED') {
      return state;
    }
    return 'CLOSED';
  }
}
