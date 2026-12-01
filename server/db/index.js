// ============================================================================
// CardioRisk - Acceso a datos (PostgreSQL, pool + migraciones)
// ============================================================================
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const MIGRATIONS_DIR = path.join(__dirname, "migrations");

// ---------------- Pool de conexiones ----------------
// Nota TLS: Neon/Render entregan cadenas con ?sslmode=require, pero node-pg
// >=8.11 mapea ese sslmode a verify-full (valida la CA contra el almacen de
// confianza de Node) y rompe con certificados gestionados. La solucion (ver
// brianc/node-postgres#2375) es retirar sslmode del string y activar TLS en
// codigo con la semantica libpq de "require": cifrar sin validar la CA.
// sslmode=verify-full / verify-ca en la cadena se respeta tal cual: quien
// traiga una CA de confianza obtiene validacion estricta.
function normalizeConnectionString(rawUrl) {
  let url = rawUrl, ssl;
  try {
    const u = new URL(rawUrl);
    const mode = u.searchParams.get("sslmode");
    if (mode && mode !== "verify-full" && mode !== "verify-ca") {
      u.searchParams.delete("sslmode");
      url = u.toString();
      // require/prefer/allow -> cifrar sin validar CA (como libpq "require")
      if (mode !== "disable") ssl = { rejectUnauthorized: false };
    }
  } catch {
    // cadena no parseable como URL estandar: pasarlo tal cual a node-pg
  }
  return { url, ssl };
}

function createPool(config = {}) {
  const poolOptions = {
    max: parseInt(process.env.PGPOOL_MAX || "10", 10),
    idleTimeoutMillis: 30_000,
    // margen configurable para abrir conexiones (arranque en frio de Neon)
    connectionTimeoutMillis: parseInt(process.env.PGCONN_TIMEOUT_MS || "5000", 10),
  };
  // Opcion A (nube): una sola cadena de conexion DATABASE_URL (Neon, Render...).
  // Tiene prioridad sobre las variables PG*.
  const rawUrl = process.env.DATABASE_URL || config.connectionString;
  if (rawUrl) {
    const { url, ssl } = normalizeConnectionString(rawUrl);
    // PGSSLMODE=require (variable) fuerza TLS aunque la cadena no lo pida
    const pool = new Pool({
      ...poolOptions,
      connectionString: url,
      ssl: process.env.PGSSLMODE === "require" ? { rejectUnauthorized: false } : ssl,
    });
    pool.on("error", (err) => console.error("[db] pool error:", err.message));
    return pool;
  }
  // Opcion B (local): variables separadas PG* (docker-compose, desarrollo)
  const pool = new Pool({
    ...poolOptions,
    ssl: process.env.PGSSLMODE === "require" ? { rejectUnauthorized: false } : undefined,
    host: process.env.PGHOST || config.host || "127.0.0.1",
    port: parseInt(process.env.PGPORT || config.port || 5432, 10),
    user: process.env.PGUSER || config.user || "cardiorisk",
    password: process.env.PGPASSWORD || config.password || "",
    database: process.env.PGDATABASE || config.database || "cardiorisk",
  });
  // errores asincronos del pool no deben tumbar el proceso
  pool.on("error", (err) => console.error("[db] pool error:", err.message));
  return pool;
}

// ---------------- Migraciones versionadas ----------------
async function migrate(pool, logger = console) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  const files = fs.readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort();
  const { rows } = await pool.query("SELECT version FROM schema_migrations");
  const applied = new Set(rows.map((r) => r.version));
  for (const f of files) {
    const version = f.replace(/\.sql$/, "");
    if (applied.has(version)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [version]);
      await client.query("COMMIT");
      logger.log(`[db] migracion aplicada: ${version}`);
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error(`migracion ${version} fallo: ${e.message}`);
    } finally {
      client.release();
    }
  }
}

// ---------------- Helpers de consulta (nombrados, con trazas) ----------------
const q = {
  async createUser(pool, { username, displayName, passwordHash }) {
    const { rows } = await pool.query(
      `INSERT INTO users (username, display_name, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, username, display_name, created_at`,
      [username, displayName, passwordHash]
    );
    return rows[0];
  },
  async getUserByUsername(pool, username) {
    const { rows } = await pool.query(
      `SELECT id, username, display_name, password_hash, role, created_at
       FROM users WHERE username = $1`, [username]);
    return rows[0] || null;
  },
  async getUserById(pool, id) {
    const { rows } = await pool.query(
      `SELECT id, username, display_name, role, created_at FROM users WHERE id = $1`, [id]);
    return rows[0] || null;
  },
  async upsertProfile(pool, userId, p) {
    const { rows } = await pool.query(
      `INSERT INTO profiles (user_id, birth_date, sex, height_cm, country, esc_region,
                             prevention, conditions, meds, alerts_config)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (user_id) DO UPDATE SET
         birth_date = EXCLUDED.birth_date, sex = EXCLUDED.sex,
         height_cm = EXCLUDED.height_cm, country = EXCLUDED.country,
         esc_region = EXCLUDED.esc_region, prevention = EXCLUDED.prevention,
         conditions = EXCLUDED.conditions, meds = EXCLUDED.meds,
         alerts_config = EXCLUDED.alerts_config, updated_at = now()
       RETURNING *`,
      [userId, p.birthDate || null, p.sex || null, p.heightCm || null,
       p.country || null, p.escRegion || null, p.prevention || "primary",
       p.conditions || [], p.meds || [], JSON.stringify(p.alerts || { bp: true, lip: true, a1c: false, w: true })]
    );
    return rows[0];
  },
  async getProfile(pool, userId) {
    const { rows } = await pool.query(`SELECT * FROM profiles WHERE user_id = $1`, [userId]);
    return rows[0] || null;
  },
  // mediciones: upsert por (user, fecha, fuente)
  async upsertMeasurement(pool, userId, m) {
    const { rows } = await pool.query(
      `INSERT INTO measurements (user_id, taken_on, sbp, dbp, weight_kg, ldl_mgdl, hba1c_pct, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (user_id, taken_on, source) DO UPDATE SET
         sbp = COALESCE(EXCLUDED.sbp, measurements.sbp),
         dbp = COALESCE(EXCLUDED.dbp, measurements.dbp),
         weight_kg = COALESCE(EXCLUDED.weight_kg, measurements.weight_kg),
         ldl_mgdl = COALESCE(EXCLUDED.ldl_mgdl, measurements.ldl_mgdl),
         hba1c_pct = COALESCE(EXCLUDED.hba1c_pct, measurements.hba1c_pct)
       RETURNING *`,
      [userId, m.takenOn, m.sbp ?? null, m.dbp ?? null, m.weightKg ?? null,
       m.ldlMgdl ?? null, m.hba1cPct ?? null, m.source || "manual"]
    );
    return rows[0];
  },
  async listMeasurements(pool, userId, limit = 365) {
    const { rows } = await pool.query(
      `SELECT id, taken_on, sbp, dbp, weight_kg, ldl_mgdl, hba1c_pct, source, created_at
       FROM measurements WHERE user_id = $1
       ORDER BY taken_on DESC, id DESC LIMIT $2`, [userId, limit]);
    return rows;
  },
  async deleteMeasurement(pool, userId, id) {
    const { rows } = await pool.query(
      `DELETE FROM measurements WHERE user_id = $1 AND id = $2 RETURNING id`, [userId, id]);
    return rows[0] || null;
  },
  async insertRiskAssessment(pool, userId, a) {
    const { rows } = await pool.query(
      `INSERT INTO risk_assessments (user_id, model, risk_pct, category, inputs, engine_version)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, model, risk_pct, category, inputs, engine_version, created_at`,
      [userId, a.model, a.riskPct, a.category, JSON.stringify(a.inputs), a.engineVersion]);
    return rows[0];
  },
  async listRiskAssessments(pool, userId, limit = 50) {
    const { rows } = await pool.query(
      `SELECT id, model, risk_pct, category, inputs, engine_version, created_at
       FROM risk_assessments WHERE user_id = $1
       ORDER BY created_at DESC LIMIT $2`, [userId, limit]);
    return rows;
  },
  // sesiones (revocacion de JWT por jti)
  async createSession(pool, jti, userId, expiresAt) {
    await pool.query(
      `INSERT INTO sessions (jti, user_id, expires_at) VALUES ($1,$2,$3)`,
      [jti, userId, expiresAt]);
  },
  async getSession(pool, jti) {
    const { rows } = await pool.query(
      `SELECT jti, user_id, revoked, expires_at FROM sessions WHERE jti = $1`, [jti]);
    return rows[0] || null;
  },
  async revokeSession(pool, jti) {
    await pool.query(`UPDATE sessions SET revoked = TRUE WHERE jti = $1`, [jti]);
  },
  async revokeAllUserSessions(pool, userId) {
    await pool.query(`UPDATE sessions SET revoked = TRUE WHERE user_id = $1`, [userId]);
  },
  async countUsers(pool) {
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM users`);
    return rows[0].n;
  },
  // ---------------- consentimientos ----------------
  async grantConsent(pool, userId, { version, textSha, ipHash, userAgent }) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // un solo consentimiento vigente por usuario: revoca los anteriores
      await client.query(
        `UPDATE consents SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId]);
      const { rows } = await client.query(
        `INSERT INTO consents (user_id, version, text_sha, ip_hash, user_agent)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [userId, version, textSha, ipHash || null, userAgent || null]);
      await client.query("COMMIT");
      return rows[0];
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  },
  async revokeConsent(pool, userId) {
    const { rows } = await pool.query(
      `UPDATE consents SET revoked_at = now()
       WHERE user_id = $1 AND revoked_at IS NULL RETURNING *`,
      [userId]);
    return rows[0] || null;
  },
  async currentConsent(pool, userId) {
    const { rows } = await pool.query(
      `SELECT * FROM consents WHERE user_id = $1 AND revoked_at IS NULL
       ORDER BY granted_at DESC LIMIT 1`, [userId]);
    return rows[0] || null;
  },
  async consentHistory(pool, userId) {
    const { rows } = await pool.query(
      `SELECT id, version, text_sha, granted_at, revoked_at FROM consents
       WHERE user_id = $1 ORDER BY granted_at DESC`, [userId]);
    return rows;
  },
  // ---------------- exportaciones ----------------
  async logExport(pool, userId, { kind, fileHash, recordCount }) {
    const { rows } = await pool.query(
      `INSERT INTO export_log (user_id, kind, file_hash, record_count)
       VALUES ($1,$2,$3,$4) RETURNING id, kind, file_hash, record_count, created_at`,
      [userId, kind, fileHash, recordCount]);
    return rows[0];
  },
  async listExports(pool, userId, limit = 20) {
    const { rows } = await pool.query(
      `SELECT id, kind, file_hash, record_count, created_at FROM export_log
       WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`, [userId, limit]);
    return rows;
  },
  // ---------------- auditoría ----------------
  async audit(pool, userId, username, action, entity, entityId, meta) {
    // username se seudonimiza; la fila sobrevive al borrado de la cuenta
    const crypto = require("node:crypto");
    const uh = username ? crypto.createHash("sha256").update(String(username)).digest("hex").slice(0, 16) : null;
    await pool.query(
      `INSERT INTO audit_log (user_id, username_hash, action, entity, entity_id, meta)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [userId || null, uh, action, entity || null, entityId != null ? String(entityId) : null, JSON.stringify(meta || {})]);
  },
  async listAudit(pool, userId, limit = 50) {
    const { rows } = await pool.query(
      `SELECT action, entity, entity_id, meta, created_at FROM audit_log
       WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`, [userId, limit]);
    return rows;
  },
};

module.exports = { createPool, migrate, q, MIGRATIONS_DIR, normalizeConnectionString };
