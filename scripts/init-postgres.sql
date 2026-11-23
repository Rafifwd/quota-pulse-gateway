-- QuotaPulse PostgreSQL Schema & Development Seed Data
-- SHA-256('sk-astra-sera-dev-001') = 359203a2810b6a5648863573307c3c62052e91f17e6499d3b95c445c4df6a29b
-- SHA-256('sk-aiho-tech-dev-001')   = 6a4f3f634c9121a9bc64c67f0eb88906650f200fa9c006fb89d018f22f5f4f42

CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY,
  slug VARCHAR(64) UNIQUE NOT NULL,
  name VARCHAR(128) NOT NULL,
  api_key_hash VARCHAR(128) UNIQUE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS upstream_providers (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  base_url TEXT NOT NULL,
  tier_type VARCHAR(24) NOT NULL CHECK (tier_type IN ('PAID_PRIMARY', 'FREE_FALLBACK', 'SECONDARY')),
  cost_per_unit_usd NUMERIC(10, 6) NOT NULL DEFAULT 0.0,
  timeout_ms INTEGER NOT NULL DEFAULT 3000,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS routing_policies (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  capability VARCHAR(64) NOT NULL,
  fail_open_on_redis_error BOOLEAN NOT NULL DEFAULT FALSE,
  allow_fallback_on_quota_exhausted BOOLEAN NOT NULL DEFAULT TRUE,
  allow_fallback_on_circuit_open BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (tenant_id, capability)
);

CREATE TABLE IF NOT EXISTS quota_tiers (
  id UUID PRIMARY KEY,
  policy_id UUID NOT NULL REFERENCES routing_policies(id) ON DELETE CASCADE,
  provider_id VARCHAR(64) NOT NULL REFERENCES upstream_providers(id),
  priority_order INTEGER NOT NULL,
  max_requests INTEGER NOT NULL CHECK (max_requests > 0),
  window_ms INTEGER NOT NULL CHECK (window_ms >= 1000),
  UNIQUE (policy_id, priority_order)
);

CREATE INDEX IF NOT EXISTS idx_tenants_api_key_hash
  ON tenants(api_key_hash) WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_quota_tiers_policy_priority
  ON quota_tiers(policy_id, priority_order);

-- Seed Tenants (API keys hashed with SHA-256)
INSERT INTO tenants (id, slug, name, api_key_hash, is_active) VALUES
  ('11111111-1111-4111-8111-111111111111', 'astra-sera-fleet', 'Astra SERA Fleet Telemetry',
   '359203a2810b6a5648863573307c3c62052e91f17e6499d3b95c445c4df6a29b', TRUE),
  ('22222222-2222-4222-8222-222222222222', 'aiho-analytics', 'AIHO Enterprise Analytics',
   '6a4f3f634c9121a9bc64c67f0eb88906650f200fa9c006fb89d018f22f5f4f42', TRUE)
ON CONFLICT (id) DO NOTHING;

-- Seed Upstream Providers (mock:// triggers deterministic internal upstream simulation)
INSERT INTO upstream_providers (id, name, base_url, tier_type, cost_per_unit_usd, timeout_ms, is_enabled) VALUES
  ('primary-maps-api', 'Enterprise Paid Route Matrix API', 'mock://primary-maps', 'PAID_PRIMARY', 0.005000, 3000, TRUE),
  ('fallback-osm-free', 'Free-Tier OpenStreetMap Router', 'mock://fallback-osm', 'FREE_FALLBACK', 0.000000, 3000, TRUE),
  ('primary-llm-gpt4', 'Primary Paid LLM Gateway', 'mock://primary-llm', 'PAID_PRIMARY', 0.015000, 5000, TRUE),
  ('fallback-llm-haiku', 'Secondary Low-Cost LLM Tier', 'mock://fallback-llm', 'FREE_FALLBACK', 0.000500, 4000, TRUE)
ON CONFLICT (id) DO NOTHING;

-- Seed Routing Policies
INSERT INTO routing_policies (id, tenant_id, capability, fail_open_on_redis_error, allow_fallback_on_quota_exhausted, allow_fallback_on_circuit_open) VALUES
  ('aaaa1111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', 'route-matrix', FALSE, TRUE, TRUE),
  ('bbbb2222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222222', 'llm-completion', TRUE, TRUE, TRUE)
ON CONFLICT (id) DO NOTHING;

-- Seed Quota Tiers (Primary = 10 req/min, Fallback = 500 req/min)
INSERT INTO quota_tiers (id, policy_id, provider_id, priority_order, max_requests, window_ms) VALUES
  ('cccc1111-1111-4111-8111-111111111111', 'aaaa1111-1111-4111-8111-111111111111', 'primary-maps-api', 1, 10, 60000),
  ('cccc2222-2222-4222-8222-222222222222', 'aaaa1111-1111-4111-8111-111111111111', 'fallback-osm-free', 2, 500, 60000),
  ('dddd1111-1111-4111-8111-111111111111', 'bbbb2222-2222-4222-8222-222222222222', 'primary-llm-gpt4', 1, 20, 60000),
  ('dddd2222-2222-4222-8222-222222222222', 'bbbb2222-2222-4222-8222-222222222222', 'fallback-llm-haiku', 2, 300, 60000)
ON CONFLICT (id) DO NOTHING;
