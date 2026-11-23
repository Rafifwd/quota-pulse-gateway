# ADR-001: Runtime & Framework Choice (Node.js 22 + TypeScript vs Go)

- **Status:** Accepted
- **Date:** 2026-11-23
- **Author:** Muhammad Rafif Widyadhana
- **Context Target:** `services/gateway-api` and `services/telemetry-worker`

---

## 1. Context & Problem Statement

QuotaPulse is a 2-service event-driven API gateway and asynchronous audit/cost-aggregation worker that sits in the hot path of external upstream APIs (LLM providers, maps/fleet telemetry, payment webhooks). The system requires:

1. **High-concurrency non-blocking I/O** for proxying parallel HTTP requests with strict timeouts.
2. **Zero-race-condition distributed state** via atomic Redis Lua scripts, rather than process-local memory locks.
3. **Strict Clean Architecture & SOLID Dependency Inversion (DIP)** so domain policies and use cases remain decoupled from Redis, PostgreSQL, RabbitMQ, MongoDB, and HTTP frameworks.
4. **High engineering velocity & maintainability** aligned with enterprise backend hiring standards (e.g., Astra SERA Backend Developer Intern & AIHO Tech) and continuity with prior routing projects (`dsh-routingV2`, `opencode-rotator`).

Two candidate runtimes were evaluated objectively:
- **Option A:** **Node.js 22 LTS + TypeScript 5 (Strict Mode)** with **Fastify** & **Vitest**.
- **Option B:** **Go 1.23+** with **stdlib `net/http` / Gin / Echo** & **testing**.

---

## 2. Objective Trade-Off Comparison

| Evaluation Criterion | Node.js 22 + TypeScript 5 (Fastify) | Go 1.23+ (Gin / Echo / `net/http`) |
| :--- | :--- | :--- |
| **Workload Profile Fit (I/O-bound Proxy & Event Consumer)** | **Excellent.** Single-threaded libuv event loop handles thousands of concurrent open HTTP sockets and Redis/RabbitMQ I/O futures with minimal context-switching overhead. | **Excellent.** Goroutines + netpoller excel at both I/O-bound and CPU-bound tasks, with lower baseline RAM footprint (~15 MB vs ~55 MB). |
| **Clean Architecture & DIP Ergonomics** | **Very High.** Structural TypeScript `interface` ports + constructor injection make mocking `QuotaGovernorPort`, `EventPublisherPort`, and `PolicyRepositoryPort` zero-boilerplate. | **Very High.** Implicit Go interfaces encourage small single-method ports, though error wrapping and generic repository helpers require more ceremony. |
| **JSON & Dynamic Payload Proxying** | **Native Advantage.** API Gateway proxies arbitrary JSON payloads, dynamic headers, and schema-flexible MongoDB audit logs without rigid struct marshaling overhead. | **Moderate Friction.** Proxying heterogeneous JSON payloads requires `map[string]any` or `json.RawMessage` workarounds. |
| **Ecosystem Maturity for Polyglot Stack** | **First-Class.** `fastify` (schema-compiled JSON serialization), `ioredis` (`defineCommand` Lua support), `pg`, `amqplib`, `mongodb`, `zod`, `vitest`. | **First-Class.** `pgx`, `go-redis`, `amqp091-go`, `mongo-go-driver`, `testify`. |
| **CPU-Bound Saturation Risk** | **Mitigated.** QuotaPulse performs no heavy CPU computation; rate-limit math runs inside Redis C/Lua, and telemetry writes run asynchronously in `telemetry-worker`. | **Lower Risk.** Multi-core scheduler handles accidental CPU spikes natively without blocking the event loop. |
| **Portfolio & Team Velocity Alignment** | **Direct Continuity.** Evolves proven routing logic from `dsh-routingV2` & `opencode-rotator` (Node.js) into strict TypeScript Clean Architecture, while directly satisfying `Node.js (TypeScript)` requirements. | **Higher Ramp-Up.** Requires rewriting domain types and testing harness conventions from scratch. |

---

## 3. Decision

We select **Node.js 22 LTS + TypeScript 5 (`strict: true`)** with **Fastify** for `gateway-api`, **Vitest** for unit and parallel concurrency burst testing, and **npm workspaces** to manage the 2-service monorepo.

### Architectural Guardrails Enforced by This Decision
1. **Strict Dependency Inversion:** `src/domain/` and `src/application/` in both services MUST contain **zero** imports from `fastify`, `ioredis`, `pg`, `amqplib`, or `mongodb`. Any future migration of a hot-path component to Go only changes infrastructure/runtime, leaving domain invariants intact.
2. **Non-Blocking Hot Path:** `gateway-api` never waits for MongoDB writes or heavy serialization; it delegates telemetry persistence via an asynchronous `EventPublisherPort` to `telemetry-worker`.
3. **Strict Schema Validation:** All incoming HTTP requests and broker event envelopes are validated at boundary interfaces using `zod` and Fastify JSON Schema.

---

## 4. Consequences

### Positive
- Rapid, type-safe iteration across both `gateway-api` and `telemetry-worker` using shared TypeScript conventions (`tsconfig.base.json`).
- Native `Promise.all` barrier testing in Vitest enables deterministic 100-request parallel concurrency burst tests directly in CI.
- Fastify delivers ~2x–3x higher HTTP throughput than Express while providing built-in correlation hooks and graceful `server.close()` lifecycle.

### Negative & Mitigations
- **Single-threaded event loop blocking risk:** Mitigated by keeping JSON payloads bounded, enforcing `AbortController` upstream timeouts, and offloading all audit aggregation and retry loops to the separate `telemetry-worker` process.
- **Runtime type erasure:** Mitigated by strict `zod` parsing at HTTP controllers and broker consumer boundaries before constructing domain entities.
