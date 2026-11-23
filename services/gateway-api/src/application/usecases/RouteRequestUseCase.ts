import { createTelemetryEvent, type EventEnvelope } from '../../domain/entities/TelemetryEvent.js';
import type { QuotaTierRule, RoutingPolicy } from '../../domain/entities/TenantPolicy.js';
import {
  IdempotencyConflictError,
  PolicyNotFoundError,
  QuotaExhaustedError,
  UnauthorizedTenantError,
  UpstreamUnavailableError,
} from '../../domain/errors/GatewayErrors.js';
import type { CircuitBreakerPort } from '../../domain/ports/CircuitBreakerPort.js';
import type { EventPublisherPort } from '../../domain/ports/EventPublisherPort.js';
import type { IdempotencyStorePort } from '../../domain/ports/IdempotencyStorePort.js';
import type { PolicyRepositoryPort } from '../../domain/ports/PolicyRepositoryPort.js';
import type { UpstreamClientPort } from '../../domain/ports/UpstreamClientPort.js';
import type { CachedIdempotentResponse } from '../../domain/value-objects/QuotaDecision.js';
import { EnforceQuotaUseCase } from './EnforceQuotaUseCase.js';

export interface RouteRequestCommand {
  readonly apiKey: string;
  readonly capability: string;
  readonly costUnits: number;
  readonly correlationId: string;
  readonly idempotencyKey?: string;
  readonly payload: Record<string, unknown>;
}

export interface RouteRequestResult {
  readonly correlationId: string;
  readonly providerId: string;
  readonly tierType: 'PAID_PRIMARY' | 'FREE_FALLBACK' | 'SECONDARY';
  readonly fallbackTriggered: boolean;
  readonly degradedMode: boolean;
  readonly idempotentReplay: boolean;
  readonly remainingQuota: number;
  readonly resetAtMs: number;
  readonly latencyMs: number;
  readonly costUsd: number;
  readonly statusCode: number;
  readonly data: Record<string, unknown>;
}

export interface RouteRequestDependencies {
  readonly policyRepository: PolicyRepositoryPort;
  readonly enforceQuota: EnforceQuotaUseCase;
  readonly idempotencyStore: IdempotencyStorePort;
  readonly circuitBreaker: CircuitBreakerPort;
  readonly upstreamClient: UpstreamClientPort;
  readonly eventPublisher: EventPublisherPort;
  readonly idempotencyTtlMs: number;
  readonly onPublishError?: (error: unknown, event: EventEnvelope) => void;
}

/**
 * Orchestrates tenant authentication, distributed idempotency locking,
 * sliding-window quota acquisition, circuit-breaker evaluation, deterministic
 * free-tier fallback routing, and non-blocking telemetry publication.
 */
export class RouteRequestUseCase {
  constructor(private readonly deps: RouteRequestDependencies) {}

  async execute(command: RouteRequestCommand): Promise<RouteRequestResult> {
    const tenant = await this.deps.policyRepository.findTenantByApiKey(command.apiKey);
    if (!tenant || !tenant.isActive) {
      throw new UnauthorizedTenantError();
    }

    const policy = await this.deps.policyRepository.findPolicy(tenant.id, command.capability);
    if (!policy || policy.tiers.length === 0) {
      throw new PolicyNotFoundError(command.capability);
    }

    let lockAcquired = false;
    if (command.idempotencyKey) {
      const lock = await this.acquireIdempotencyLock(
        tenant.id,
        command.idempotencyKey,
        command.correlationId
      );
      if (lock.replay) {
        return lock.replay;
      }
      lockAcquired = true;
    }

    try {
      const result = await this.routeAcrossTiers(tenant.id, policy, command);

      if (lockAcquired && command.idempotencyKey) {
        const snapshot: CachedIdempotentResponse = {
          statusCode: result.statusCode,
          providerId: result.providerId,
          tierType: result.tierType,
          fallbackTriggered: result.fallbackTriggered,
          degradedMode: result.degradedMode,
          latencyMs: result.latencyMs,
          costUsd: result.costUsd,
          remainingQuota: result.remainingQuota,
          resetAtMs: result.resetAtMs,
          data: result.data,
        };
        await this.deps.idempotencyStore.saveCompletedResponse(
          tenant.id,
          command.idempotencyKey,
          command.correlationId,
          snapshot,
          this.deps.idempotencyTtlMs
        );
      }

      return result;
    } catch (error) {
      if (lockAcquired && command.idempotencyKey) {
        await this.deps.idempotencyStore
          .releaseLock(tenant.id, command.idempotencyKey)
          .catch(() => undefined);
      }
      throw error;
    }
  }

  private async acquireIdempotencyLock(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string
  ): Promise<{ replay?: RouteRequestResult }> {
    const acquired = await this.deps.idempotencyStore.tryAcquireLock(
      tenantId,
      idempotencyKey,
      correlationId,
      this.deps.idempotencyTtlMs
    );

    if (acquired.acquired) {
      return {};
    }

    if (acquired.existing.status === 'IN_PROGRESS') {
      throw new IdempotencyConflictError(idempotencyKey);
    }

    const cached = acquired.existing.response;
    return {
      replay: {
        correlationId,
        providerId: cached.providerId,
        tierType: cached.tierType,
        fallbackTriggered: cached.fallbackTriggered,
        degradedMode: cached.degradedMode,
        idempotentReplay: true,
        remainingQuota: cached.remainingQuota,
        resetAtMs: cached.resetAtMs,
        latencyMs: cached.latencyMs,
        costUsd: cached.costUsd,
        statusCode: cached.statusCode,
        data: cached.data,
      },
    };
  }

  private async routeAcrossTiers(
    tenantId: string,
    policy: RoutingPolicy,
    command: RouteRequestCommand
  ): Promise<RouteRequestResult> {
    const orderedTiers = [...policy.tiers]
      .filter((tier) => tier.provider.isEnabled)
      .sort((a, b) => a.priorityOrder - b.priorityOrder);

    if (orderedTiers.length === 0) {
      throw new UpstreamUnavailableError('No enabled upstream providers in routing policy');
    }

    let lastQuotaExhaustion: { limit: number; remaining: number; resetAtMs: number } | null = null;
    let upstreamFailureCount = 0;

    for (let index = 0; index < orderedTiers.length; index++) {
      const tier = orderedTiers[index]!;
      const nextTier = orderedTiers[index + 1] ?? null;
      const isFallbackTier = index > 0;

      const circuitCheck = await this.safeCanExecuteCircuit(tier.provider.id, policy);
      if (!circuitCheck.allowed) {
        if (policy.allowFallbackOnCircuitOpen && nextTier) {
          continue;
        }
        upstreamFailureCount++;
        break;
      }

      const quotaDecision = await this.deps.enforceQuota.execute({
        tenantId,
        capability: command.capability,
        providerId: tier.provider.id,
        limit: tier.maxRequests,
        windowMs: tier.windowMs,
        costUnits: command.costUnits,
        requestId: command.correlationId,
        failOpenOnRedisError: policy.failOpenOnRedisError,
      });

      if (!quotaDecision.allowed) {
        lastQuotaExhaustion = {
          limit: tier.maxRequests,
          remaining: quotaDecision.remaining,
          resetAtMs: quotaDecision.resetAtMs,
        };

        const fallbackId =
          policy.allowFallbackOnQuotaExhausted && nextTier ? nextTier.provider.id : null;

        this.publishNonBlocking(
          createTelemetryEvent('QuotaExhausted', tenantId, command.correlationId, {
            capability: command.capability,
            providerId: tier.provider.id,
            limit: tier.maxRequests,
            windowMs: tier.windowMs,
            currentUsage: quotaDecision.currentUsage,
            resetAtMs: quotaDecision.resetAtMs,
            fallbackProviderId: fallbackId,
          })
        );

        if (fallbackId) {
          continue;
        }
        break;
      }

      const upstreamOutcome = await this.invokeTier(
        tenantId,
        policy,
        tier,
        command,
        isFallbackTier,
        quotaDecision.degradedMode,
        quotaDecision.remaining,
        quotaDecision.resetAtMs
      );

      if (upstreamOutcome.success) {
        return upstreamOutcome.result;
      }

      upstreamFailureCount++;
      if (!policy.allowFallbackOnCircuitOpen || !nextTier) {
        break;
      }
    }

    if (upstreamFailureCount > 0 && !lastQuotaExhaustion) {
      throw new UpstreamUnavailableError();
    }

    if (lastQuotaExhaustion) {
      throw new QuotaExhaustedError(
        lastQuotaExhaustion.limit,
        lastQuotaExhaustion.remaining,
        lastQuotaExhaustion.resetAtMs
      );
    }

    throw new UpstreamUnavailableError();
  }

  private async invokeTier(
    tenantId: string,
    _policy: RoutingPolicy,
    tier: QuotaTierRule,
    command: RouteRequestCommand,
    fallbackTriggered: boolean,
    degradedMode: boolean,
    remainingQuota: number,
    resetAtMs: number
  ): Promise<{ success: true; result: RouteRequestResult } | { success: false }> {
    try {
      const upstreamResponse = await this.deps.upstreamClient.invoke(tier.provider, {
        capability: command.capability,
        correlationId: command.correlationId,
        payload: command.payload,
      });

      if (upstreamResponse.statusCode >= 500) {
        await this.recordFailureAndMaybeEmit(
          tenantId,
          tier.provider.id,
          command.correlationId,
          `Upstream returned HTTP ${upstreamResponse.statusCode}`
        );
        return { success: false };
      }

      await this.deps.circuitBreaker.recordSuccess(tier.provider.id).catch(() => undefined);

      const costUsd = Number((tier.provider.costPerUnitUsd * command.costUnits).toFixed(6));

      this.publishNonBlocking(
        createTelemetryEvent('RequestRouted', tenantId, command.correlationId, {
          capability: command.capability,
          providerId: tier.provider.id,
          tierType: tier.provider.tierType,
          statusCode: upstreamResponse.statusCode,
          latencyMs: upstreamResponse.latencyMs,
          costUsd,
          unitsConsumed: command.costUnits,
          fallbackTriggered,
          degradedMode,
        })
      );

      return {
        success: true,
        result: {
          correlationId: command.correlationId,
          providerId: tier.provider.id,
          tierType: tier.provider.tierType,
          fallbackTriggered,
          degradedMode,
          idempotentReplay: false,
          remainingQuota,
          resetAtMs,
          latencyMs: upstreamResponse.latencyMs,
          costUsd,
          statusCode: upstreamResponse.statusCode,
          data: upstreamResponse.data,
        },
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown upstream failure';
      await this.recordFailureAndMaybeEmit(
        tenantId,
        tier.provider.id,
        command.correlationId,
        errorMessage
      );
      return { success: false };
    }
  }

  private async safeCanExecuteCircuit(
    providerId: string,
    policy: RoutingPolicy
  ): Promise<{ allowed: boolean }> {
    try {
      return await this.deps.circuitBreaker.canExecute(providerId);
    } catch {
      return { allowed: policy.failOpenOnRedisError };
    }
  }

  private async recordFailureAndMaybeEmit(
    tenantId: string,
    providerId: string,
    correlationId: string,
    lastError: string
  ): Promise<void> {
    try {
      const transition = await this.deps.circuitBreaker.recordFailure(providerId);
      if (transition.trippedToOpen) {
        this.publishNonBlocking(
          createTelemetryEvent('CircuitOpened', tenantId, correlationId, {
            providerId,
            previousState: transition.previousState,
            newState: transition.currentState,
            failureCount: transition.failureCount,
            cooldownMs: transition.cooldownMs,
            lastError,
          })
        );
      }
    } catch {
      // Circuit state write failures must not mask upstream fallback handling
    }
  }

  private publishNonBlocking(event: EventEnvelope): void {
    void this.deps.eventPublisher.publish(event).catch((err: unknown) => {
      this.deps.onPublishError?.(err, event);
    });
  }
}
