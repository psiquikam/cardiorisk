-- ============================================================================
-- CardioRisk 002: consentimiento, exportaciones y trazabilidad (auditoría)
-- Fase 2 (retiro del consentimiento) + Fase 6 (informes/exportación) del roadmap
-- ============================================================================

-- Consentimiento explícito para el tratamiento de datos (con historial)
CREATE TABLE consents (
  id          BIGSERIAL PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version     TEXT NOT NULL,                    -- versión del texto de consentimiento
  text_sha    TEXT NOT NULL,                    -- SHA-256 del texto aceptado (inmutabilidad)
  granted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at  TIMESTAMPTZ,                      -- NULL = vigente
  ip_hash     TEXT,                             -- IP seudonimizada (SHA-256 truncado)
  user_agent  TEXT                              -- navegador declarado al aceptar
);
CREATE INDEX idx_consents_user ON consents(user_id, granted_at DESC);

-- Registro de exportaciones (control de datos exportados)
CREATE TABLE export_log (
  id           BIGSERIAL PRIMARY KEY,
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('csv','pdf')),
  file_hash    TEXT NOT NULL,                   -- SHA-256 del archivo entregado
  record_count INT NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_exports_user ON export_log(user_id, created_at DESC);

-- Pista de auditoría (trazabilidad de acciones sensibles)
-- user_id se anula si la cuenta desaparece; username_hash mantiene la trazabilidad seudonimizada
CREATE TABLE audit_log (
  id           BIGSERIAL PRIMARY KEY,
  user_id      UUID REFERENCES users(id) ON DELETE SET NULL,
  username_hash TEXT,
  action       TEXT NOT NULL,                   -- consent.grant / consent.revoke / account.delete / export.csv / export.pdf
  entity       TEXT,
  entity_id    TEXT,
  meta         JSONB NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_user ON audit_log(user_id, created_at DESC);
CREATE INDEX idx_audit_action ON audit_log(action);
