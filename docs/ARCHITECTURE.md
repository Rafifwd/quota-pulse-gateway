# QuotaPulse System Architecture & Failure Mode Analysis

This document defines the end-to-end topology, execution sequences, polyglot data schemas, JSON event contracts, and resiliency matrix for **QuotaPulse**.

---

## 1. System Topology

QuotaPulse separates synchronous hot-path request governance (`gateway-api`) from asynchronous telemetry persistence and cost attribution (`telemetry-worker`) across an event-driven broker boundary.

```mermaid
flowchart LR
    Client["Client / Downstream App\n(X-Api-Key, X-Idempotency-Key, X-Request-Id)"]

    subgraph GW["Service 1: gateway-api (Fastify + TS)"]
        Ctrl["HTTP Controller & Zod Validation"]
        RouteUC["RouteRequestUseCase"]
        QuotaUC["EnforceQuotaUseCase"]
        Ports["Domain Ports\n(DIP Interfaces)"]
    end

    subgraph HotState["Hot-Path Stores"]
        PG[("PostgreSQL\nTenants, Policies,\nProviders")]
        Redis[("Redis\nLua Sliding Window,\nIdempotency NX,\nCircuit Breaker")]
    end

    subgraph Upstreams["External Upstream Providers"]
        Primary["Primary Provider\n(Paid / Tier-1)"]
        Fallback["Fallback Provider\n(Free-Tier / Secondary)"]
    end

    subgraph Broker["Message Broker"]
        RMQ[["RabbitMQ Exchange\n(quotapulse.events)\n+ DLX (quotapulse.dlx)"]]
    end

    subgraph Worker["Service 2: telemetry-worker"]
        Consumer["Event Consumer\n(Manual ACK / NACK)"]
        ProcessUC["ProcessTelemetryEventUseCase\n(Idempotent Check + Backoff)"]
    end

    subgraph AuditStore["Audit & Cost Persistence"]
        Mongo[("MongoDB\ntelemetry_events (TTL)\ndead_letter_events")]
    end

    Client -->|"POST /v1/proxy/route"| Ctrl
    Ctrl --> RouteUC
    RouteUC --> QuotaUC
    RouteUC --> Ports
    QuotaUC --> Ports
    Ports -->|"Policy Lookup"| PG
    Ports -->|"Lua EVAL / SET NX"| Redis
    Ports -->|"Timeout + Retry"| Primary
    Ports -->|"Deterministic Failover"| Fallback
    Ports -.->|"Async Non-Blocking Publish\n(correlationId)"| RMQ
    RMQ -->|"At-Least-Once Delivery"| Consumer
    Consumer --> ProcessUC
    ProcessUC -->|"Idempotent Insert + Cost Rollup"| Mongo
```

---

## 2. Core Sequence Diagrams

### 2.1 Primary Quota Exhaustion (`429`) & Deterministic Free-Tier Fallback

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant G as gateway-api
    participant R as Redis (Lua Governor)
    participant P as Primary Provider
    participant F as Fallback Free-Tier
    participant B as RabbitMQ
    participant W as telemetry-worker
    participant M as MongoDB

    C->>G: POST /v1/proxy/route (X-Request-Id: req-101)
    G->>R: SET idemp:tenant:key IN_PROGRESS NX PX 60000
    R-->>G: OK (Lock Acquired)
    G->>R: EVAL SLIDING_WINDOW_QUOTA_LUA (primary, limit=10)
    R-->>G: [allowed=0, remaining=0, resetAt=...]
    G-->>B: Publish QuotaExhausted (correlationId=req-101)
    Note over G,F: Policy enables deterministic fallback on quota exhaustion
    G->>R: EVAL SLIDING_WINDOW_QUOTA_LUA (fallback, limit=100)
    R-->>G: [allowed=1, remaining=89]
    G->>F: HTTP POST (timeout=3000ms, X-Request-Id=req-101)
    F-->>G: 200 OK (cost=$0.00)
    G->>R: SET idemp:tenant:key COMPLETED XX PX 60000
    G-->>B: Publish RequestRouted (provider=fallback, fallback=true)
    G-->>C: 200 OK (X-Quota-Fallback: true, X-Request-Id: req-101)

    B->>W: Deliver QuotaExhausted + RequestRouted
    W->>M: Check eventId uniqueness & insert audit log
    M-->>W: Inserted
    W->>B: ACK
```

### 2.2 Upstream Timeout, Circuit Breaker Trip & Worker DLQ Handling

```mermaid
sequenceDiagram
    autonumber
    participant G as gateway-api
    participant R as Redis (Circuit Breaker)
    participant P as Primary Provider
    participant B as RabbitMQ + DLX
    participant W as telemetry-worker
    participant M as MongoDB

    G->>R: EVAL CIRCUIT_BREAKER_CAN_EXECUTE (primary)
    R-->>G: CLOSED
    G->>P: HTTP POST (AbortController 3000ms)
    P--xG: Timeout / 503 Service Unavailable
    G->>R: EVAL CIRCUIT_BREAKER_RECORD_FAILURE (threshold=5)
    R-->>G: Transitioned to OPEN (cooldown=15000ms)
    G-->>B: Publish CircuitOpened (provider=primary, state=OPEN)

    Note over B,M: Later, if MongoDB is temporarily unreachable
    B->>W: Deliver Event (eventId=evt-99)
    W->>M: saveAuditLog(evt-99)
    M--xW: MongoNetworkError
    loop Exponential Backoff (attempt 1..maxRetries)
        W->>M: Retry saveAuditLog(evt-99)
        M--xW: Still Unreachable
    end
    W->>M: Fallback saveDeadLetter (or NACK to RabbitMQ DLX)
    W->>B: NACK (requeue=false -> routes to quotapulse.dlx)
```

---

## 3. Polyglot Data Schemas

### 3.1 PostgreSQL Schema (`tenants`, `upstream_providers`, `routing_policies`, `quota_tiers`)

```sql
CREATE TABLE tenants (
  id UUID PRIMARY KEY,
  slug VARCHAR(64) UNIQUE NOT NULL,
  name VARCHAR(128) NOT NULL,
  api_key_hash VARCHAR(128) UNIQUE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE upstream_providers (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  base_url TEXT NOT NULL,
  tier_type VARCHAR(24) NOT NULL CHECK (tier_type IN ('PAID_PRIMARY', 'FREE_FALLBACK', 'SECONDARY')),
  cost_per_unit_usd NUMERIC(10, 6) NOT NULL DEFAULT 0.0,
  timeout_ms INTEGER NOT NULL DEFAULT 3000,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE routing_policies (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  capability VARCHAR(64) NOT NULL,
  fail_open_on_redis_error BOOLEAN NOT NULL DEFAULT FALSE,
  allow_fallback_on_quota_exhausted BOOLEAN NOT NULL DEFAULT TRUE,
  allow_fallback_on_circuit_open BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (tenant_id, capability)
);

CREATE TABLE quota_tiers (
  id UUID PRIMARY KEY,
  policy_id UUID NOT NULL REFERENCES routing_policies(id) ON DELETE CASCADE,
  provider_id VARCHAR(64) NOT NULL REFERENCES upstream_providers(id),
  priority_order INTEGER NOT NULL,
  max_requests INTEGER NOT NULL CHECK (max_requests > 0),
  window_ms INTEGER NOT NULL CHECK (window_ms >= 1000),
  UNIQUE (policy_id, priority_order)
);

CREATE INDEX idx_tenants_api_key_hash ON tenants(api_key_hash) WHERE is_active = TRUE;
CREATE INDEX idx_quota_tiers_policy_priority ON quota_tiers(policy_id, priority_order);
```

### 3.2 MongoDB Collections & Indexes (`quotapulse_audit`)

#### Collection: `telemetry_events`
- **Unique Index:** `{ eventId: 1 }` (`unique: true`) — guarantees at-least-once consumer idempotency even if a message is redelivered after a worker crash before `ACK`.
- **Query Index:** `{ tenantId: 1, processedAt: -1 }` — fast per-tenant audit timeline queries.
- **Tracing Index:** `{ correlationId: 1 }` — end-to-end tracing via `X-Request-Id`.
- **TTL Index:** `{ expiresAt: 1 }` (`expireAfterSeconds: 0`) — automatic 30-day retention pruning without batch delete locks.

#### Collection: `dead_letter_events`
- **Unique Index:** `{ eventId: 1, failedAt: -1 }` — stores poison payloads or events that exhausted `WORKER_MAX_RETRIES` along with `errorReason` and `retryCount`.

#### Collection: `tenant_cost_rollups`
- **Unique Compound Index:** `{ tenantId: 1, providerId: 1, bucketDate: 1 }` — atomic `$inc` daily cost and request counters per tenant/provider.

---

## 4. JSON Event Contracts

Every event published across RabbitMQ / Redis Streams conforms to a versioned envelope:

```json
{
  "eventId": "f6a4b7d2-4f9e-4c0c-9a2e-7b2f91e0b111",
  "eventType": "RequestRouted | QuotaExhausted | CircuitOpened",
  "schemaVersion": "1.0.0",
  "correlationId": "req-7c2f9e0a-1b44-4d5e-9a10-9c88b21a0001",
  "occurredAt": "2026-11-23T13:30:00.123Z",
  "tenantId": "astra-sera-fleet",
  "payload": {}
}
```

### Event Payloads
1. **`RequestRouted`:**
   ```json
   {
     "capability": "route-matrix",
     "providerId": "fallback-osm-free",
     "tierType": "FREE_FALLBACK",
     "statusCode": 200,
     "latencyMs": 42,
     "costUsd": 0,
     "unitsConsumed": 1,
     "fallbackTriggered": true,
     "degradedMode": false
   }
   ```
2. **`QuotaExhausted`:**
   ```json
   {
     "capability": "route-matrix",
     "providerId": "primary-maps-api",
     "limit": 10,
     "windowMs": 60000,
     "currentUsage": 10,
     "resetAtMs": 1795440660000,
     "fallbackProviderId": "fallback-osm-free"
   }
   ```
3. **`CircuitOpened`:**
   ```json
   {
     "providerId": "primary-maps-api",
     "previousState": "CLOSED",
     "newState": "OPEN",
     "failureCount": 5,
     "cooldownMs": 15000,
     "lastError": "Upstream timeout after 3000ms"
   }
   ```

---

## 5. Failure Modes & Resiliency Matrix

| Failure Mode | Detection Mechanism | Mitigation & Behavior | Trade-Off |
| :--- | :--- | :--- | :--- |
| **A. Redis Down / Unreachable** | `ioredis` command error / connection timeout | Controlled per-policy via `failOpenOnRedisError`:<br>• **`true` (Fail-Open):** Falls back to process-local token limiter (`degradedMode: true`) so critical customer traffic continues.<br>• **`false` (Fail-Closed):** Returns `503 Service Unavailable` to prevent uncontrolled billing/quota leaks on paid APIs. | Fail-open risks slight multi-replica quota overshoot during Redis outage; fail-closed prioritizes strict cost protection. |
| **B. Upstream Slow / `5xx` Storm** | `AbortController` timeout (`3000ms`) + HTTP `5xx` status | Increments Redis Circuit Breaker counter; at `CIRCUIT_FAILURE_THRESHOLD` (5), trips state to `OPEN` for `CIRCUIT_COOLDOWN_MS` (15s), emits `CircuitOpened`, and immediately routes subsequent requests to fallback provider with 0 timeout wait. | Brief transient error exposure for the first 5 failing requests before fast-fail protects tail latency. |
| **C. Message Broker Publish Slow / Down** | Non-blocking publish wrapper with short timeout | `gateway-api` logs structured error with `correlationId` and returns the upstream response to the client without inflating HTTP tail latency (`P99`). | Telemetry completeness may lag during a broker outage while user-facing API availability stays 100%. |
| **D. MongoDB Down During Worker Processing** | Driver `MongoError` / write timeout | `ProcessTelemetryEventUseCase` retries with exponential backoff + jitter up to `WORKER_MAX_RETRIES`. On exhaustion, persists record to `DeadLetterRepositoryPort` and/or NACKs to RabbitMQ `quotapulse.dlx` without crashing the worker. | Delayed audit visibility until DLQ replay, with zero data loss and zero crash loops. |
| **E. Duplicate Parallel Request (`X-Idempotency-Key`)** | Atomic `SET NX PX` lock | First request owns lock (`IN_PROGRESS`); concurrent duplicates receive `409 Conflict`; subsequent retries after completion receive cached `200 OK` replay without upstream call or quota deduction. | Requires clients to supply deterministic `X-Idempotency-Key` for mutating/billed requests. |
