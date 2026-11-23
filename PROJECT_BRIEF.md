# Project Brief: QuotaPulse — Event-Driven API Gateway, Redis Quota Governor & Audit Worker

> **Workspace Type:** Distributed Backend Engineering, Microservices & Concurrency Control  
> **Owner:** Muhammad Rafif Widyadhana (Computer Science Sem 5, Universitas Padjadjaran)  
> **Target Audience:** Backend Engineering Teams (Astra Career AIF — SERA Backend Developer Intern & AIHO Tech)

---

## 1. Tujuan Pembuatan Project & Konteks Strategis

### 1.1 Masalah Nyata yang Diselesaikan
Dalam sistem modern yang bergantung pada banyak *upstream API* atau *internal downstream services* (misal layanan pembayaran, peta/telemetri armada, notifikasi, atau provider LLM), kegagalan beruntun (*cascading failure*) sering terjadi karena:
- **Quota Exhaustion & Rate-Limit Stampede (`429`):** Banyak request paralel menembak endpoint secara bersamaan tanpa koordinasi kuota terpusat, membuat provider memblokir seluruh aplikasi.
- **Tight Coupling antara Request Path dan Audit Logging:** Proses pencatatan telemetri, *cost attribution*, dan webhook retry dilakukan secara sinkron di jalur HTTP utama sehingga meningkatkan *tail latency*.
- **Race Condition pada Alokasi Resource:** Tanpa *distributed lock* dan *idempotency key*, request duplikat memicu eksekusi ganda atau pembengkakan kuota.

### 1.2 Keterkaitan dengan Portofolio Sebelumnya
Project ini adalah **evolusi arsitektur enterprise (Microservices + Event-Driven)** dari tool nyata yang sudah dibangun di `~/Projects/`:
- Pola *multi-provider routing*, pemisahan `429 quota error` vs *local contention*, dan *free-tier-first fallback* dari **`dsh-routingV2`** & **`opencode-rotator`**.
- Pola *atomic concurrency guard* dan *idempotency* dari **`tennis-booking-fresh`**.
- Kali ini dikemas ulang menjadi arsitektur **2-Service Clean Backend** yang memenuhi standar *production backend* perusahaan besar.

### 1.3 Gap Role Astra Career (AIF Sem 5) yang Ditutup
Project ini secara spesifik menutup **`gap_must_have`** pada **SERA — Backend Developer Intern (#2)**:
- `Node.js (TypeScript)` atau `Golang` *(tidak lagi hanya Python FastAPI)*
- `Microservices` (2 service terpisah dengan boundary komunikasi yang jelas)
- `Modern Architecture (Event-Driven / Message Broker)` via **Redis Streams** atau **RabbitMQ**
- `Redis` (*distributed rate limiter*, *sliding window / token bucket*, *idempotency lock*, *circuit breaker state*)
- `NoSQL (MongoDB)` (penyimpanan *immutable event/audit log* & *telemetry payload* bervolume tinggi) + `RDBMS (PostgreSQL)` (konfigurasi *tenant, policy, & quota rules* yang relasional)
- `Unit Testing & SOLID Principles` (Clean Architecture dengan *dependency inversion* + *parallel concurrency tests*)

---

## 2. Standar Profesional, Best Practices & Common Practices

Agar project ini mencerminkan kemampuan Backend Engineer yang paham arsitektur modern dan siap kerja di lingkungan korporat, seluruh codebase wajib menerapkan standar berikut:

### 2.1 Struktur Direktori Standar (Monorepo Multi-Service + Clean Architecture)
```text
quota-pulse-gateway/
├── PROJECT_BRIEF.md
├── README.md                        # Arsitektur Mermaid, trade-off, API docs, cara run Docker
├── docker-compose.yml               # Orchestration: gateway-api, telemetry-worker, postgres, redis, mongo, (rabbitmq)
├── docs/
│   ├── adr/
│   │   ├── ADR-001-runtime-choice.md    # Pemilihan Node.js TS vs Go beserta trade-off
│   │   └── ADR-002-broker-and-storage.md # Polyglot persistence (Postgres vs Redis vs MongoDB)
│   ├── ARCHITECTURE.md              # System topology, sequence diagram, failure modes
│   └── openapi.yaml                 # Kontrak REST API (Swagger/OpenAPI 3.0)
├── services/
│   ├── gateway-api/                 # Service 1: Routing, Redis Rate Limiter, Circuit Breaker, Publisher
│   │   ├── src/
│   │   │   ├── domain/              # Entities, Value Objects, Policy Rules, Repository Interfaces
│   │   │   ├── application/         # Usecases (RouteRequest, EnforceQuota, CheckIdempotency)
│   │   │   ├── infrastructure/      # Redis (Lua scripts), Postgres adapter, Broker publisher, Upstream HTTP
│   │   │   └── interfaces/          # HTTP controllers, middlewares, validation schemas, healthchecks
│   │   └── tests/                   # Unit tests (mocked ports) & concurrency burst tests
│   └── telemetry-worker/            # Service 2: Event Consumer, Retry/DLQ, Cost Aggregator -> MongoDB
│       ├── src/
│       │   ├── domain/
│       │   ├── application/
│       │   ├── infrastructure/      # Broker consumer, MongoDB repository, DLQ handler
│       │   └── index.ts / main.go
│       └── tests/
└── scripts/                         # Load/burst verification scripts & seeders
```

### 2.2 Common & Best Practices yang Wajib Diterapkan
1. **Prinsip SOLID & Clean Architecture:**
   - **Dependency Inversion (DIP):** Layer `domain/` dan `application/` tidak boleh mengimpor library Redis, PostgreSQL, atau framework HTTP secara langsung; gunakan *interface/port* (mis. `QuotaStore`, `EventPublisher`, `PolicyRepository`) agar unit test bisa memakai *in-memory mock/fake* dengan sangat cepat.
   - **Single Responsibility (SRP):** Pisahkan *Rate Limiting*, *Circuit Breaking*, *Provider Selection*, dan *Event Publishing* ke komponen terpisah.
2. **Polyglot Persistence yang Tepat Guna (Bukan Asal Pakai Tech Stack):**
   - **PostgreSQL (RDBMS):** Menyimpan data transaksional & relasional yang butuh integritas tinggi (`tenants`, `routing_policies`, `upstream_providers`, `quota_tiers`).
   - **Redis (In-Memory Atomic State):** Menyimpan state cepat & atomik menggunakan **Redis Lua Script** atau `MULTI/EXEC` untuk *Sliding Window Rate Limiter*, *Idempotency Key (`SET NX EX`)*, dan *Circuit Breaker state (`CLOSED / OPEN / HALF_OPEN`)*.
   - **MongoDB (NoSQL):** Menyimpan *append-only telemetry events*, *payload audit trail*, dan *raw upstream error snapshots* dengan skema fleksibel dan *TTL / compound index*.
3. **Event-Driven Reliability:**
   - Gunakan pola **Consumer Group**, **At-Least-Once Delivery** dengan *idempotent consumer* (berbasis `event_id` unik), serta **Dead-Letter Queue (DLQ)** untuk pesan yang gagal diproses setelah N percobaan.
4. **Observability & Graceful Shutdown:**
   - Implementasikan *Correlation ID (`X-Request-Id`)* yang menembus dari `gateway-api` $\rightarrow$ *message broker* $\rightarrow$ `telemetry-worker` $\rightarrow$ *MongoDB log*.
   - Implementasikan `SIGTERM`/`SIGINT` *graceful shutdown* dan endpoint `/health/live` serta `/health/ready`.
5. **Testing Rigor:**
   - **Unit Tests:** Menguji seluruh logika bisnis & fallback policy tanpa menyentuh database sungguhan (mocked interfaces).
   - **Concurrency Verification Test:** Uji tembak 50–100 request paralel ke endpoint berkuota batas (mis. batas = 10 request/menit) untuk membuktikan **0 quota leak** dan fallback berjalan deterministik.

---

## 3. Mandat Riset untuk Agent di Direktori Ini

**Instruksi untuk AI Agent yang bekerja di dalam direktori `/home/rafif/Projects/quota-pulse-gateway/`:**

Sebelum menulis kode service atau `docker-compose.yml`, **lakukan riset arsitektural mendalam terlebih dahulu** dan dokumentasikan di `docs/ARCHITECTURE.md` serta `docs/adr/`:

1. **Riset Pemilihan Stack & Runtime (`ADR-001`):**
   - Bandingkan secara objektif **Node.js + TypeScript** (mis. Fastify/Express + Vitest/Jest + ioredis + pg + mongoose/mongodb) vs **Go** (mis. Gin/Fiber/Echo + stdlib `net/http` + `go-redis` + `pgx` + `mongo-driver`) ditinjau dari keselarasan dengan skill Rafif (`dsh-routingV2` & `opencode-rotator` memakai Node.js) dan daya jual ke JD SERA Backend Intern. Berikan rekomendasi final beserta alasannya.
2. **Riset Pola Concurrency & Rate Limiting (`ADR-002`):**
   - Riset algoritma rate limiting di Redis (**Sliding Window Log/Counter via Lua Script** vs **Token Bucket**) agar bebas *race condition* pada lingkungan terdistribusi.
   - Bandingkan **Redis Streams (Consumer Groups)** vs **RabbitMQ (AMQP Exchanges + DLX)** untuk broker antar 2 microservice ini (pertimbangkan kompleksitas setup Docker vs standar industri di JD SERA).
3. **Riset Skema Data & Kontrak Event:**
   - Rancang skema tabel **PostgreSQL** (`tenants`, `policies`, `providers`), skema koleksi & indeks **MongoDB** (`telemetry_events`, `dead_letter_events`), serta format **JSON Event Schema** (`RequestRouted`, `QuotaExhausted`, `CircuitOpened`).
4. **Riset Skenario Kegagalan (*Failure Modes*):**
   - Petakan apa yang terjadi jika: (a) Redis down (*fail-open vs fail-closed*), (b) upstream lambat (*timeout & circuit breaker*), (c) MongoDB down saat worker memproses event (*retry backoff & DLQ*).

> **Output Pertama yang Diharapkan:** `docs/adr/ADR-001-runtime-choice.md`, `docs/adr/ADR-002-broker-and-storage.md`, dan `docs/ARCHITECTURE.md` sebelum mulai mengimplementasikan `services/`.
