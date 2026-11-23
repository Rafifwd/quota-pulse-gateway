import { randomUUID } from 'node:crypto';
import type { ProviderTierType } from './TenantPolicy.js';
import type { CircuitStatus } from '../value-objects/CircuitState.js';

export type TelemetryEventType = 'RequestRouted' | 'QuotaExhausted' | 'CircuitOpened';

export interface RequestRoutedPayload {
  readonly capability: string;
  readonly providerId: string;
  readonly tierType: ProviderTierType;
  readonly statusCode: number;
  readonly latencyMs: number;
  readonly costUsd: number;
  readonly unitsConsumed: number;
  readonly fallbackTriggered: boolean;
  readonly degradedMode: boolean;
}

export interface QuotaExhaustedPayload {
  readonly capability: string;
  readonly providerId: string;
  readonly limit: number;
  readonly windowMs: number;
  readonly currentUsage: number;
  readonly resetAtMs: number;
  readonly fallbackProviderId: string | null;
}

export interface CircuitOpenedPayload {
  readonly providerId: string;
  readonly previousState: CircuitStatus;
  readonly newState: CircuitStatus;
  readonly failureCount: number;
  readonly cooldownMs: number;
  readonly lastError: string;
}

export type TelemetryEventPayload =
  | RequestRoutedPayload
  | QuotaExhaustedPayload
  | CircuitOpenedPayload;

export interface EventEnvelope<T extends TelemetryEventPayload = TelemetryEventPayload> {
  readonly eventId: string;
  readonly eventType: TelemetryEventType;
  readonly schemaVersion: '1.0.0';
  readonly correlationId: string;
  readonly occurredAt: string;
  readonly tenantId: string;
  readonly payload: T;
}

export function createTelemetryEvent<T extends TelemetryEventPayload>(
  eventType: TelemetryEventType,
  tenantId: string,
  correlationId: string,
  payload: T,
  now: Date = new Date()
): EventEnvelope<T> {
  return {
    eventId: randomUUID(),
    eventType,
    schemaVersion: '1.0.0',
    correlationId,
    occurredAt: now.toISOString(),
    tenantId,
    payload,
  };
}
