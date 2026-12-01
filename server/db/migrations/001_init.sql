-- ============================================================================
-- CardioRisk - Migracion 001: esquema inicial
-- PostgreSQL 14+ (usa gen_random_uuid, disponible con pgcrypto o PG13+ nativo)
-- ============================================================================

CREATE TABLE IF NOT EXISTS schema_migrations (
  version     TEXT PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- username en minusculas por convencion de la app (unique case-sensitive basta)
  username      VARCHAR(30) UNIQUE NOT NULL,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,              -- scrypt
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Perfil clinico (1:1 con users)
CREATE TABLE IF NOT EXISTS profiles (
  user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  birth_date    DATE,
  sex           CHAR(1) CHECK (sex IN ('M','F')),
  height_cm     NUMERIC(5,1) CHECK (height_cm BETWEEN 100 AND 250),
  country       CHAR(3),                    -- ISO 3166-1 alpha-3 (region OMS)
  esc_region    TEXT CHECK (esc_region IN ('low','moderate','high','very_high')),
  prevention    TEXT NOT NULL DEFAULT 'primary' CHECK (prevention IN ('primary','secondary')),
  conditions    TEXT[] NOT NULL DEFAULT '{}',   -- htn, dm2, dlp, ckd, famhx
  meds          TEXT[] NOT NULL DEFAULT '{}',   -- informativo, sin dosis
  alerts_config JSONB NOT NULL DEFAULT '{"bp":true,"lip":true,"a1c":false,"w":true}'::jsonb,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Mediciones de bitacora
CREATE TABLE IF NOT EXISTS measurements (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  taken_on   DATE NOT NULL,
  sbp        SMALLINT CHECK (sbp IS NULL OR sbp BETWEEN 60 AND 300),
  dbp        SMALLINT CHECK (dbp IS NULL OR dbp BETWEEN 30 AND 200),
  weight_kg  NUMERIC(5,1) CHECK (weight_kg IS NULL OR weight_kg BETWEEN 25 AND 400),
  ldl_mgdl   SMALLINT CHECK (ldl_mgdl IS NULL OR ldl_mgdl BETWEEN 10 AND 500),
  hba1c_pct  NUMERIC(3,1) CHECK (hba1c_pct IS NULL OR hba1c_pct BETWEEN 3 AND 20),
  source     TEXT NOT NULL DEFAULT 'manual',   -- manual | calc
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, taken_on, source),
  CHECK (sbp IS NOT NULL OR dbp IS NOT NULL OR weight_kg IS NOT NULL OR ldl_mgdl IS NOT NULL OR hba1c_pct IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_measurements_user_date ON measurements (user_id, taken_on DESC);

-- Calculos de riesgo (snapshot inmutable de inputs + version del motor)
CREATE TABLE IF NOT EXISTS risk_assessments (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model          TEXT NOT NULL CHECK (model IN ('SCORE2','SCORE2-OP','WHO_LAB','WHO_NONLAB','PCE','FRS')),
  risk_pct       NUMERIC(5,2) NOT NULL CHECK (risk_pct >= 0 AND risk_pct < 100),
  category       TEXT NOT NULL,
  inputs         JSONB NOT NULL,
  engine_version TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_risk_user_date ON risk_assessments (user_id, created_at DESC);

-- Sesiones revocables (logout / cambio de contrasena)
CREATE TABLE IF NOT EXISTS sessions (
  jti        UUID PRIMARY KEY,               -- id del token
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issued_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked    BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
