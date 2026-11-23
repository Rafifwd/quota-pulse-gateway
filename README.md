# QuotaPulse — Event-Driven API Gateway, Redis Quota Governor & Audit Worker

[![CI Verification](https://github.com/Rafifwd/quota-pulse-gateway/actions/workflows/ci.yml/badge.svg)](https://github.com/Rafifwd/quota-pulse-gateway/actions/workflows/ci.yml)
[![Node.js 22](https://img.shields.io/badge/Node.js-22%20LTS-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript 5](https://img.shields.io/badge/TypeScript-5.7%20Strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Clean Architecture](https://img.shields.io/badge/Architecture-Clean%20%2B%20SOLID-0F172A)](./docs/ARCHITECTURE.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

**QuotaPulse** is a production-grade, 2-service Clean Architecture backend system designed to prevent **upstream rate-limit stampedes (`429`)**, eliminate **hot-path audit latency**, and guarantee **0 quota leaks** under parallel request bursts using **Redis Lua atomic concurrency primitives**, **RabbitMQ / Redis Streams**, **PostgreSQL**, and **MongoDB**.

---

## System Architecture

```mermaid
flowchart LR
    Client["Client\n(X-Api-Key, X-Idempotency-Key, X-Request-Id)"]
    GW["Service 1: gateway-api\n(Fastify + Clean Architecture)"]
    PG[("PostgreSQL\nTenants, Policies,\nQuota Tiers")]
    Redis[("Redis\nLua Sliding Window,\nIdempotency NX,\nCircuit Breaker")]
    RMQ[["RabbitMQ Exchange\n(quotapulse.events)\n+ DLX (quotapulse.dlx)"]]
    Worker["Service 2: telemetry-worker\n(Idempotent Consumer + Backoff)"]
    Mongo[("MongoDB\ntelemetry_events (TTL)\ndead_letter_events")]
    Primary["Primary Upstream\n(PAID_PRIMARY)"]
    Fallback["Fallback Upstream\n(FREE_FALLBACK)"]

    Client -->|"POST /v1/proxy/route"| GW
    GW -->|"Policy Lookup"| PG
    GW -->|"Atomic Lua EVAL / SET NX"| Redis
    GW -->|"Primary Route"| Primary
    GW -->|"Deterministic Failover"| Fallback
    GW -.->|"Non-blocking Async Event"| RMQ
    RMQ -->|"Manual ACK/NACK"| Worker
    Worker -->|"Unique eventId + Cost Rollup"| Mongo
```

---

## Key Engineering Highlights

1. **Zero-Leak Distributed Quota Enforcement (`SLIDING_WINDOW_QUOTA_LUA`):**
   - Replaces race-prone `GET` + `INCR` patterns with single-tick atomic Redis Lua scripts (`ZREMRANGEBYSCORE` $\rightarrow$ `ZCARD` $\rightarrow$ conditional `ZADD` $\rightarrow$ `PEXPIRE`).
   - Verified under **100-request parallel concurrency bursts** against a strict 10 req/min primary cap: **10 primary hits, 90 deterministic free-tier fallbacks (or `429`), 0 quota leaks**.
2. **Distributed Idempotency Lock (`SET NX PX`):**
   - Prevents duplicate upstream charges and double quota deductions: concurrent in-flight duplicates receive `409 Conflict`, while completed retries replay the cached snapshot (`X-Idempotent-Replay: true`).
3. **Resilient Circuit Breaker & Failure-Mode Policies:**
   - Redis-backed `CLOSED` $\rightarrow$ `OPEN` $\rightarrow$ `HALF_OPEN` state machine trips on upstream timeouts/`5xx` storms and fails over immediately.
   - Configurable `failOpenOnRedisError` per tenant policy (fail-open degraded local limiter vs strict fail-closed `503`).
4. **Decoupled Event-Driven Audit & Cost Attribution (`telemetry-worker`):**
   - Non-blocking `EventPublisherPort` keeps `gateway-api` tail latency independent of MongoDB writes.
   - Consumer enforces idempotency via unique `eventId` index, retries transient MongoDB outages with exponential backoff, and routes persistent failures/poison payloads to **Dead-Letter Queue (`dead_letter_events` / RabbitMQ DLX)**.
5. **Strict Clean Architecture & SOLID (DIP):**
   - `src/domain/` and `src/application/` in both microservices have **zero imports** from Fastify, `ioredis`, `pg`, `amqplib`, or `mongodb`, enforced automatically in [CI](./.github/workflows/ci.yml).

---

## Polyglot Persistence Strategy

| Datastore | Service Owner | Responsibility & Justification |
| :--- | :--- | :--- |
| **PostgreSQL** | `gateway-api` | Relational source of truth for `tenants`, `upstream_providers`, `routing_policies`, and ordered `quota_tiers` with ACID foreign-key integrity. |
| **Redis** | `gateway-api` | Sub-millisecond atomic state for Sliding Window logs, `SET NX` Idempotency Locks, and Circuit Breaker transitions. |
| **RabbitMQ** *(or Redis Streams)* | `gateway-api` $\rightarrow$ `telemetry-worker` | Isolates telemetry backpressure from hot-path Redis memory; provides Topic Routing + native Dead-Letter Exchange (`quotapulse.dlx`). |
| **MongoDB** | `telemetry-worker` | High-throughput append-only `telemetry_events` (with 30-day TTL index), `tenant_cost_rollups`, and `dead_letter_events`. |

---

## Documentation & Architecture Artifacts

- [**ADR-001: Runtime Choice (Node.js 22 + TypeScript vs Go)**](./docs/adr/ADR-001-runtime-choice.md)
- [**ADR-002: Redis Lua Concurrency, Broker Selection & Polyglot Storage**](./docs/adr/ADR-002-broker-and-storage.md)
- [**System Architecture, DDL, Event Schemas & Failure Modes**](./docs/ARCHITECTURE.md)
- [**OpenAPI 3.0.3 Specification**](./docs/openapi.yaml)
- [**Contributing & Conventional Commits Protocol**](./CONTRIBUTING.md)

---

## Quick Start

### 1. Run Unit & 100-Request Parallel Burst Verification (No Docker Required)

```bash
npm ci
npm run typecheck
npm test
npm run verify:burst
```

### 2. Run Full Polyglot Stack via Docker Compose

```bash
cp .env.example .env
docker compose up --build -d
```

Check health probes:

```bash
curl -s http://localhost:8080/health/ready
curl -s http://localhost:8081/health/ready
```

Send a quota-governed request (Primary limit = `10 req/min`, then auto-failover to `fallback-osm-free`):

```bash
curl -i -X POST http://localhost:8080/v1/proxy/route \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: sk-astra-sera-dev-001" \
  -H "X-Idempotency-Key: trip-req-001" \
  -H "X-Request-Id: trace-demo-001" \
  -d '{
    "capability": "route-matrix",
    "costUnits": 1,
    "payload": {
      "origin": "-6.2088,106.8456",
      "destination": "-6.9175,107.6191"
    }
  }'
```

Inspect real-time quota & circuit state:

```bash
curl -s http://localhost:8080/v1/quotas/astra-sera-fleet
```
