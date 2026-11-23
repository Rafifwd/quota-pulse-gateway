---
name: Bug Report
about: Report a concurrency issue, quota leak, routing bug, or worker failure
title: "[BUG] "
labels: bug
assignees: ""
---

## Bug Description
<!-- Concise summary of the defect and expected vs actual behavior. -->

## Affected Component
- [ ] `services/gateway-api`
- [ ] `services/telemetry-worker`
- [ ] `infrastructure` (Redis Lua / Postgres / RabbitMQ / MongoDB)
- [ ] `docker-compose` / Scripts

## Reproduction Steps & Concurrency Context
1. Policy / quota configuration:
2. Request concurrency / headers (`X-Request-Id`, `X-Idempotency-Key`):
3. Observed HTTP status / telemetry event / DLQ state:

## Logs / Stack Trace
```text
Paste structured JSON logs here (ensure no secrets or API keys are included).
```
