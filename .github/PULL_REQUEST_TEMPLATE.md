## Summary

<!-- Describe what this PR changes and WHY. Reference any relevant ADR or Issue. -->

## Type of Change

- [ ] `feat`: New feature / capability
- [ ] `fix`: Bug fix / race condition fix
- [ ] `arch` / `docs`: Architecture decision, ADR, or documentation update
- [ ] `test`: Unit or concurrency verification test
- [ ] `build` / `ci`: Docker, dependencies, or CI pipeline update

## Clean Architecture & Reliability Checklist

- [ ] **Dependency Inversion:** `domain/` and `application/` layers contain zero imports from `infrastructure/` or external database/HTTP libraries.
- [ ] **Failure Mode Coverage:** Considered Redis unavailability (`failOpenOnRedisError`), upstream timeouts, and worker MongoDB retry/DLQ behavior.
- [ ] **Correlation & Observability:** `X-Request-Id` (`correlationId`) is preserved end-to-end across HTTP headers, broker messages, and MongoDB audit logs.
- [ ] **Idempotency:** Duplicate requests (`X-Idempotency-Key`) and duplicate broker events (`eventId`) are handled safely without double-billing or duplicate writes.

## Verification Evidence

```bash
# Paste test / typecheck / burst verification output here
npm run typecheck
npm test
```
