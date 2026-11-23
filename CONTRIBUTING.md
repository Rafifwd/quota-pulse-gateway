# Contributing & Senior Engineering Git Protocol

This repository follows strict production backend engineering workflows, **Conventional Commits 1.0.0**, and **Clean Architecture** dependency boundaries.

---

## 1. Commit Message Protocol

Every commit MUST follow the Conventional Commits specification with an explicit scope:

```text
<type>(<scope>): <imperative summary in lowercase, max 72 chars>

[optional body: explain WHY the change was made, trade-offs, and invariants]

[optional footer(s): Refs / BREAKING CHANGE]
```

### Allowed Types
| Type | Purpose |
| :--- | :--- |
| `feat` | New domain capability, endpoint, worker handler, or resiliency policy |
| `fix` | Bug fix, race condition patch, or error handling correction |
| `arch` | Architectural boundary changes, ADR decisions, or port/adapter refactoring |
| `docs` | Documentation, ADRs, sequence diagrams, OpenAPI specs, or README updates |
| `test` | Unit tests, concurrency burst tests, or test fixture improvements |
| `refactor` | Internal restructuring without changing observable behavior |
| `perf` | Latency, throughput, Lua script, or Mongo/Postgres index optimizations |
| `build` | Dockerfiles, `docker-compose.yml`, dependencies, or workspace scripts |
| `ci` | GitHub Actions workflows, templates, or static analysis configs |
| `chore` | Repository hygiene, `.gitignore`, `.editorconfig`, license, tooling |

### Allowed Scopes
- `repo` — Root repository setup, governance, workspace config
- `arch` — ADRs (`docs/adr/`), `ARCHITECTURE.md`, OpenAPI specs
- `gateway` — `services/gateway-api`
- `worker` — `services/telemetry-worker`
- `concurrency` — Rate limiting, Lua scripts, idempotency, burst tests
- `infra` — Docker Compose, database seeders, CI/CD, scripts
- `docs` — General markdown documentation

### Atomic Commit Discipline
1. **One logical concern per commit:** Never mix documentation/ADR changes, feature implementations, and unrelated infra edits into a single commit.
2. **Explain the *Why*, not the *What*:** Diffs show *what* changed; commit bodies must document *why* a trade-off was chosen (e.g., Lua `ZREMRANGEBYSCORE` atomicity vs naive `GET`/`INCR`).
3. **Never commit broken builds:** `npm run typecheck` and `npm test` must pass before committing.

---

## 2. Branch Naming Convention

- `feat/<short-kebab-topic>` — New features (e.g., `feat/redis-lua-sliding-window`)
- `fix/<short-kebab-topic>` — Bug fixes (e.g., `fix/idempotency-in-flight-race`)
- `arch/<adr-or-topic>` — Architecture proposals & ADRs (e.g., `arch/adr-002-broker-choice`)
- `docs/<short-kebab-topic>` — Documentation updates
- `ci/<short-kebab-topic>` — CI pipeline or automation updates

---

## 3. Clean Architecture & SOLID Code Quality Gates

Before opening a Pull Request, verify all dependency rules:

1. **Dependency Inversion Rule (`domain/` & `application/`):**
   - `src/domain/**` MUST have **zero** third-party runtime imports (`ioredis`, `pg`, `amqplib`, `mongodb`, `fastify`).
   - `src/application/**` may only depend on `src/domain/**` and pure standard utilities.
   - All I/O (Redis, PostgreSQL, RabbitMQ, MongoDB, HTTP) enters strictly via `src/domain/ports/*` interfaces implemented in `src/infrastructure/*`.
2. **Observability & Correlation:**
   - Every HTTP request and emitted domain event must propagate `X-Request-Id` (`correlationId`).
   - Never block the `gateway-api` HTTP response waiting on MongoDB audit writes.
3. **Concurrency & Idempotency Verification:**
   - Quota governance logic must be backed by parallel burst tests proving **0 quota leak** under concurrent execution.
   - Worker consumers must remain idempotent under at-least-once redelivery (`eventId` deduplication).

---

## 4. Local Pre-Push Checklist

```bash
npm run typecheck
npm test
npm run verify:burst
```
