// ============================================================================
// CardioRisk - Configuracion del pool: DATABASE_URL (nube) vs PG* (local)
// Garantiza que el despliegue Render + Neon no rompa el modo local y que el
// manejo de sslmode siga la semantica libpq (ver server/db/index.js).
// ============================================================================
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { createPool, normalizeConnectionString } = require("../server/db");

const NEON_POOLED =
  "postgresql://usuario:password@ep-ejemplo-123-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require";

function withEnv(vars, fn) {
  return async () => {
    const backup = {};
    for (const [k, v] of Object.entries(vars)) {
      backup[k] = process.env[k];
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    try { await fn(); } finally {
      for (const [k, v] of Object.entries(backup)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  };
}

test("DATABASE_URL (cadena unica tipo Neon/Render) define la conexion", withEnv(
  { DATABASE_URL: NEON_POOLED },
  async () => {
    const pool = createPool();
    assert.ok(pool.options.connectionString.startsWith("postgresql://usuario:password@ep-ejemplo-123-pooler"));
    assert.ok(!pool.options.connectionString.includes("sslmode"), "sslmode se retira del string");
    assert.deepEqual(pool.options.ssl, { rejectUnauthorized: false }, "TLS se activa en codigo");
    await pool.end();
  })
);

test("sslmode=require en la cadena: se retira y se cifra sin validar CA (semantica libpq)", () => {
  const { url, ssl } = normalizeConnectionString(NEON_POOLED);
  assert.ok(!url.includes("sslmode"));
  assert.deepEqual(ssl, { rejectUnauthorized: false });
});

test("sslmode=verify-full se respeta: validacion estricta de la CA", () => {
  const raw = NEON_POOLED.replace("sslmode=require", "sslmode=verify-full");
  const { url, ssl } = normalizeConnectionString(raw);
  assert.equal(url, raw, "la cadena no se toca");
  assert.equal(ssl, undefined, "pg la valida contra el almacen de confianza");
});

test("otros parametros de la cadena se conservan al retirar sslmode", () => {
  const raw = NEON_POOLED + "&options=-c%20statement_timeout%3D30000";
  const { url } = normalizeConnectionString(raw);
  assert.ok(url.includes("statement_timeout"), "options se conserva");
  assert.ok(!url.includes("sslmode"));
});

test("sslmode=disable no activa TLS", () => {
  const raw = NEON_POOLED.replace("sslmode=require", "sslmode=disable");
  const { ssl } = normalizeConnectionString(raw);
  assert.equal(ssl, undefined);
});

test("cadena sin sslmode queda intacta (BD local via DATABASE_URL)", () => {
  const raw = "postgresql://cardiorisk@127.0.0.1:5433/cardiorisk_local";
  const { url, ssl } = normalizeConnectionString(raw);
  assert.equal(url, raw);
  assert.equal(ssl, undefined);
});

test("PGSSLMODE=require activa TLS con variables PG* (modo local/docker-compose)", withEnv(
  { DATABASE_URL: undefined, PGSSLMODE: "require", PGHOST: "127.0.0.1", PGPORT: "5433" },
  async () => {
    const pool = createPool({ database: "cardiorisk_test" });
    assert.equal(pool.options.host, "127.0.0.1");
    assert.equal(pool.options.port, 5433);
    assert.equal(pool.options.database, "cardiorisk_test");
    assert.deepEqual(pool.options.ssl, { rejectUnauthorized: false });
    await pool.end();
  })
);

test("sin DATABASE_URL ni PGSSLMODE: conexion local sin TLS", withEnv(
  { DATABASE_URL: undefined, PGSSLMODE: undefined, PGHOST: "127.0.0.1", PGPORT: "5433" },
  async () => {
    const pool = createPool({ host: "127.0.0.1", port: 5433, database: "cardiorisk_test" });
    assert.equal(pool.options.host, "127.0.0.1");
    assert.equal(pool.options.ssl, undefined);
    await pool.end();
  })
);

test("PGCONN_TIMEOUT_MS ajusta el timeout de conexion (cold start de Neon)", withEnv(
  { DATABASE_URL: undefined, PGCONN_TIMEOUT_MS: "10000" },
  async () => {
    const pool = createPool();
    assert.equal(pool.options.connectionTimeoutMillis, 10000);
    await pool.end();
  })
);
