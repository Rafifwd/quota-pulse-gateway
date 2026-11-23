# ADR-002: Distributed Concurrency Control, Message Broker & Polyglot Persistence

- **Status:** Accepted
- **Date:** 2026-11-23
- **Author:** Muhammad Rafif Widyadhana
- **Scope:** Redis Lua Scripts, Event Broker (RabbitMQ vs Redis Streams), and PostgreSQL / Redis / MongoDB boundaries

---

## Part A — Distributed Rate Limiting & Concurrency Control in Redis

### 1. Why Naive `GET` + `INCR` Fails Under Parallel Bursts
In a horizontally scaled gateway (multiple `gateway-api` replicas or concurrent async handlers in Node.js), naive rate-limiting (`val = GET key; if val < limit then INCR key`) suffers from a classic **Time-of-Check to Time-of-Use (TOCTOU)** race condition:

1. 100 parallel requests arrive when usage is `9/10`.
2. Multiple requests concurrently read `val = 9` before any `INCR` commits.
3. All reading requests pass `val < 10` and execute `INCR`, leaking quota to `15/10` or higher — causing **rate-limit stampede (`429`)** at the upstream provider.

### 2. Rate-Limiting Algorithm Comparison

| Algorithm | Boundary Accuracy | Memory Cost | Atomic Distributed Fit | Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **Fixed Window Counter** | **Poor.** Allows 2x burst at window edges (e.g., 10 req at `00:59.9` + 10 req at `01:00.1`). | $O(1)$ per key | Simple `INCR`/`EXPIRE` | Rejected (boundary burst leak) |
| **Token Bucket** | **Good.** Smooth refill rate + controlled burst capacity. | $O(1)$ (2 fields: tokens, lastRefill) | Requires Lua script | Good for smoothing, harder to explain strict per-minute audit caps |
| **Sliding Window Log (Sorted Set + Lua)** | **Exact (0 leak).** Eliminates boundary spikes by pruning timestamps older than `now - windowMs` on every check. | $O(N)$ members in window (`N = maxRequests`) | **Single atomic Redis Lua `EVAL`** | **Selected** for strict per-tenant/provider quota caps |
| **Sliding Window Counter** | **Approximate.** Weighted interpolation of previous + current bucket. | $O(1)$ | Requires Lua script | Alternative if `N > 100k` req/min per key |

**Decision:** Use **Atomic Sliding Window Log via Redis Lua Script** (`ZREMRANGEBYSCORE` + `ZCARD` + conditional `ZADD` + `PEXPIRE`) for quota enforcement, **Atomic `SET NX PX`** for Idempotency Locks, and an **Atomic Lua State Machine** for Distributed Circuit Breaking.

### 3. Exact Redis Lua Specifications

#### 3.1 Atomic Sliding Window Quota (`SLIDING_WINDOW_QUOTA_LUA`)
Executes inside Redis's single-threaded Lua VM, guaranteeing linearizability across all gateway replicas:

```lua
-- KEYS[1] = quota:{scope}:{id}
-- ARGV[1] = nowMs (integer timestamp)
-- ARGV[2] = windowMs (integer window duration)
-- ARGV[3] = limit (max units allowed in window)
-- ARGV[4] = cost (units consumed by this request, default 1)
-- ARGV[5] = memberPrefix (unique request/correlation id)

local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local prefix = ARGV[5]

local windowStart = now - window
redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)

local current = redis.call('ZCARD', key)
if (current + cost) > limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local resetAt = now + window
  if #oldest >= 2 then
    resetAt = tonumber(oldest[2]) + window
  end
  return { 0, math.max(0, limit - current), resetAt, current }
end

for i = 1, cost do
  redis.call('ZADD', key, now, prefix .. ':' .. tostring(i))
end
redis.call('PEXPIRE', key, window)

local newCount = current + cost
local oldestAfter = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local resetAt = now + window
if #oldestAfter >= 2 then
  resetAt = tonumber(oldestAfter[2]) + window
end

return { 1, math.max(0, limit - newCount), resetAt, newCount }
```

#### 3.2 Atomic Idempotency Lock (`SET key value NX PX ttl`)
- Incoming `X-Idempotency-Key` attempts `SET idemp:{tenantId}:{key} '{"status":"IN_PROGRESS"}' NX PX <ttlMs>`.
- If `NX` fails (`nil`), the gateway reads the existing record:
  - If `status === 'COMPLETED'`, return the cached HTTP response immediately without deducting quota or calling upstream.
  - If `status === 'IN_PROGRESS'`, reject immediately with `409 Conflict` (`Idempotency-In-Progress`) to prevent concurrent duplicate execution.
- Once upstream completes, `SET idemp:{tenantId}:{key} '{"status":"COMPLETED", ...}' XX PX <ttlMs>` persists the replayable snapshot.

#### 3.3 Distributed Circuit Breaker (`CIRCUIT_BREAKER_LUA`)
- Maintains `cb:{providerId}` hash with `{ state: 'CLOSED' | 'OPEN' | 'HALF_OPEN', failures: int, openedAt: ms }`.
- Transitions atomically:
  - `CLOSED` $\rightarrow$ `OPEN` when consecutive failures $\ge$ `failureThreshold`.
  - `OPEN` $\rightarrow$ `HALF_OPEN` (allowing a single probe) once `now - openedAt >= cooldownMs`, resetting `openedAt = now` atomically so concurrent requests do not stampede a recovering upstream.
  - `HALF_OPEN` $\rightarrow$ `CLOSED` on probe success, or back to `OPEN` on probe failure.

---

## Part B — Message Broker Selection: RabbitMQ vs Redis Streams

| Dimension | RabbitMQ (AMQP 0-9-1 + Topic Exchange + DLX) | Redis Streams (`XADD` / `XREADGROUP` / `XACK`) |
| :--- | :--- | :--- |
| **Fault Domain Isolation** | **Strict Isolation.** Telemetry burst or consumer lag in RabbitMQ cannot consume Redis RAM reserved for hot-path quota/circuit state. | **Shared Fate.** Stream backlog shares Redis memory/single thread with the real-time rate limiter. |
| **Dead-Letter Queue (DLQ)** | **Native (`x-dead-letter-exchange`).** Rejected/nacked messages automatically route to `quotapulse.dlx` $\rightarrow$ `telemetry.audit.dlq`. | **Manual.** Requires custom `XPENDING` + `XCLAIM` + manual `XADD` to a separate dead-letter stream. |
| **Operational Complexity** | Medium (dedicated Erlang broker container + management UI on `:15672`). | Low (reuses existing Redis instance). |
| **Enterprise Alignment (SERA / Banking / Logistics)** | **Industry Standard** for reliable asynchronous job/audit pipelines with explicit routing keys (`telemetry.*`). | Growing adoption for lightweight event buses and ultra-low-latency streaming. |

**Decision:**
1. Adopt **RabbitMQ (AMQP 0-9-1 with Topic Exchange `quotapulse.events` + Dead-Letter Exchange `quotapulse.dlx`)** as the **primary production broker** (`BROKER_DRIVER=rabbitmq`) to isolate hot-path quota memory in Redis from telemetry backpressure and leverage native DLX semantics.
2. Behind the Clean Architecture `EventPublisherPort` / `EventConsumerPort` interfaces, also implement **Redis Streams (`BROKER_DRIVER=redis-streams`)** (`XADD` + `XREADGROUP` + `XACK`) so lightweight environments without RabbitMQ can still operate with full Consumer Group semantics.

---

## Part C — Polyglot Persistence Rationale

Each datastore solves one specific data access pattern; consolidating them into one engine creates avoidable failure modes:

| Store | Role in QuotaPulse | Why This Engine (and Not Others) |
| :--- | :--- | :--- |
| **PostgreSQL (RDBMS)** | Source of truth for `tenants`, `upstream_providers`, `routing_policies`, and `quota_tiers`. | Requires ACID integrity, foreign keys, relational joins across tenant $\rightarrow$ policy $\rightarrow$ ordered provider fallback tiers, and infrequent writes. |
| **Redis (In-Memory Atomic)** | Ephemeral distributed state: Sliding Window logs, Idempotency locks, Circuit Breaker states. | Sub-millisecond latency and single-threaded Lua atomicity eliminate distributed race conditions without row-lock contention on PostgreSQL. |
| **MongoDB (NoSQL Document)** | Append-only `telemetry_events`, raw upstream error snapshots, and `dead_letter_events`. | High write throughput, flexible schema for heterogeneous upstream error payloads, native TTL expiration (`expiresAt`), and compound analytical indexes (`{ tenantId: 1, processedAt: -1 }`). |
