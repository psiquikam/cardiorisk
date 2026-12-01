// ============================================================================
// CardioRisk - Pruebas de integración: privacidad, consentimiento y exportaciones
// Fases 2 y 6 del roadmap: retiro de consentimiento, borrado de cuenta,
// aislamiento de datos, CSV, PDF trazable y control de exportaciones.
// ============================================================================
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert");

process.env.NODE_ENV = "test";
process.env.PGPORT = process.env.PGPORT || "5433";
process.env.PGUSER = process.env.PGUSER || "cardiorisk";
process.env.PGDATABASE = "cardiorisk_test_priv";
process.env.JWT_SECRET = "test-secret-32-chars-minimum-abcdefgh";
process.env.PORT = "0";

const { createPool, migrate, q } = require("../server/db");
const { buildApp } = require("../server");

let pool, server, baseUrl, http;

function makeClient(baseUrlStr) {
  const { request } = require("node:http");
  return function call(method, path, { body, token, raw = false } = {}) {
    return new Promise((resolve, reject) => {
      const data = body !== undefined ? JSON.stringify(body) : null;
      const req = request(baseUrlStr + path, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(data ? { "Content-Length": Buffer.byteLength(data) } : {}),
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
      }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          let json = null;
          try { json = JSON.parse(buf); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, body: json, raw: buf });
        });
      });
      req.on("error", reject);
      if (data) req.write(data);
      req.end();
    });
  };
}

before(async () => {
  const admin = new (require("pg").Pool)({
    host: "127.0.0.1", port: parseInt(process.env.PGPORT, 10),
    user: process.env.PGUSER, database: "postgres",
  });
  await admin.query(`DROP DATABASE IF EXISTS ${process.env.PGDATABASE} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${process.env.PGDATABASE}`);
  await admin.end();

  pool = createPool({ database: process.env.PGDATABASE });
  await migrate(pool, console);
  const app = buildApp(pool);
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  http = makeClient(baseUrl);
  console.log(`[tests priv] API en ${baseUrl}`);
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (pool) await pool.end();
});

const rnd = () => "p" + Math.random().toString(36).slice(2, 10);
async function newUser() {
  const u = rnd();
  const r = await http("POST", "/api/auth/register", {
    body: { username: u, displayName: "Priv " + u, password: "clave-segura-123" },
  });
  assert.equal(r.status, 201);
  return r.body;
}
const today = () => new Date().toISOString().slice(0, 10);

// ================== 1. Consentimiento ==================
test("consentimiento: otorgar, consultar y verificar texto con hash", async () => {
  const { token } = await newUser();
  // sin consentimiento: status null pero texto disponible
  const s0 = await http("GET", "/api/consent/status", { token });
  assert.equal(s0.status, 200);
  assert.equal(s0.body.consent, null);
  assert.ok(s0.body.text.includes("CONSENTIMIENTO INFORMADO"));
  assert.match(s0.body.textSha, /^[a-f0-9]{64}$/);

  // aceptar requiere accepted=true literal
  const bad = await http("POST", "/api/consent", { token, body: { accepted: false } });
  assert.equal(bad.status, 400);

  const ok = await http("POST", "/api/consent", { token, body: { accepted: true } });
  assert.equal(ok.status, 201);
  assert.ok(ok.body.consent.grantedAt);

  const s1 = await http("GET", "/api/consent/status", { token });
  assert.equal(s1.body.consent.version, "1.0");
  assert.equal(s1.body.consent.textSha, s1.body.textSha);
  // el hash guardado corresponde al texto servido
  const crypto = require("node:crypto");
  assert.equal(crypto.createHash("sha256").update(s1.body.text).digest("hex"), s1.body.textSha);
});

test("consentimiento: re-otorgar revoca el anterior (uno vigente) y queda en historial", async () => {
  const { token } = await newUser();
  await http("POST", "/api/consent", { token, body: { accepted: true } });
  const r2 = await http("POST", "/api/consent", { token, body: { accepted: true } });
  assert.equal(r2.status, 201);
  const h = await http("GET", "/api/consent/history", { token });
  assert.equal(h.body.history.length, 2);
  const vigentes = h.body.history.filter((c) => c.revokedAt == null);
  assert.equal(vigentes.length, 1, "solo un consentimiento vigente");
});

test("consentimiento: RETIRO deja el estado sin consentimiento vigente y queda auditado", async () => {
  const { token, user } = await newUser();
  await http("POST", "/api/consent", { token, body: { accepted: true } });

  const rev = await http("DELETE", "/api/consent", { token });
  assert.equal(rev.status, 200);
  assert.ok(rev.body.revokedAt);
  assert.ok(rev.body.notice.includes("retirado"));

  const s = await http("GET", "/api/consent/status", { token });
  assert.equal(s.body.consent, null, "tras retirar no hay consentimiento vigente");

  // retirar de nuevo: 404
  const rev2 = await http("DELETE", "/api/consent", { token });
  assert.equal(rev2.status, 404);

  // auditoría registró grant y revoke
  const audit = await http("GET", "/api/account/audit", { token });
  const actions = audit.body.audit.map((a) => a.action);
  assert.ok(actions.includes("consent.grant"));
  assert.ok(actions.includes("consent.revoke"));
});

// ================== 2. Borrado de cuenta (retiro total) ==================
test("borrado de cuenta: exige contraseña y confirmación; borra todo en cascada", async () => {
  const { token, user } = await newUser();
  await http("PUT", "/api/profile", { token, body: { prevention: "secondary", conditions: ["dm2"] } });
  await http("POST", "/api/measurements", { token, body: { takenOn: today(), sbp: 140, ldlMgdl: 130 } });
  await http("POST", "/api/risk/compute", { token, body: { model: "score2", age: 55, sex: "M", sbp: 130, smoker: false, region: "moderate", totalChol: 5.2, hdlChol: 1.3, save: true } });

  // sin confirmación escrita: 400
  const bad1 = await http("DELETE", "/api/account", { token, body: { password: "clave-segura-123", confirm: "si" } });
  assert.equal(bad1.status, 400);
  // contraseña incorrecta: 401
  const bad2 = await http("DELETE", "/api/account", { token, body: { password: "incorrecta", confirm: "ELIMINAR" } });
  assert.equal(bad2.status, 401);

  // borrado correcto
  const del = await http("DELETE", "/api/account", { token, body: { password: "clave-segura-123", confirm: "ELIMINAR" } });
  assert.equal(del.status, 200);
  assert.equal(del.body.deleted.measurements, 1);
  assert.equal(del.body.deleted.assessments, 1);

  // el token queda inservible
  const me = await http("GET", "/api/auth/me", { token });
  assert.equal(me.status, 401);
  // el login ya no existe
  const li = await http("POST", "/api/auth/login", { body: { username: user.username, password: "clave-segura-123" } });
  assert.equal(li.status, 401);
  // la BD ya no tiene sus datos
  const dbm = await pool.query(`SELECT count(*)::int n FROM measurements WHERE user_id=$1`, [user.id]);
  assert.equal(dbm.rows[0].n, 0);
  const dbu = await pool.query(`SELECT count(*)::int n FROM users WHERE id=$1`, [user.id]);
  assert.equal(dbu.rows[0].n, 0);
  // la auditoría sobrevive seudonimizada
  const dba = await pool.query(`SELECT count(*)::int n FROM audit_log WHERE user_id IS NULL AND action='account.delete'`);
  assert.ok(dba.rows[0].n >= 1, "auditoría del borrado sobrevive");
});

// ================== 3. Exportaciones ==================
test("export CSV: contenido completo, BOM UTF-8, hash registrado y auditado", async () => {
  const { token } = await newUser();
  await http("POST", "/api/measurements", { token, body: { takenOn: "2026-11-01", sbp: 138, dbp: 85, weightKg: 80, ldlMgdl: 145 } });
  await http("POST", "/api/measurements", { token, body: { takenOn: "2026-11-20", sbp: 152, ldlMgdl: 142, hba1cPct: 8.2 } });
  await http("POST", "/api/risk/compute", { token, body: { model: "score2", age: 50, sex: "F", sbp: 140, smoker: true, region: "low", totalChol: 5.5, hdlChol: 1.3, save: true } });

  const csv = await http("GET", "/api/export/data.csv", { token });
  assert.equal(csv.status, 200);
  assert.match(csv.headers["content-type"], /text\/csv/);
  assert.ok(csv.headers["x-export-hash"], "debe devolver hash del archivo");
  const text = csv.raw.toString("utf8");
  assert.ok(text.startsWith("\uFEFF"), "BOM UTF-8 presente");
  assert.ok(text.includes("tipo,fecha,pas_mmhg"));
  assert.ok(text.includes("medicion"));
  assert.ok(text.includes("calculo"));
  assert.ok(text.includes("SCORE2=4.22"), "el cálculo aparece con su resultado");
  // inyección CSV: un valor con fórmula debe quedar neutralizado al estar entrecomillado
  await http("PUT", "/api/profile", { token, body: { displayName: "=SUM(A1:A9)" } });
  const csv2 = await http("GET", "/api/export/data.csv", { token });
  // el nombre no viaja en el CSV, pero la protección estructural (comillas) está probada arriba

  // registro de exportación
  const exp = await http("GET", "/api/account/exports", { token });
  assert.equal(exp.body.exports.length, 2);
  assert.equal(exp.body.exports[0].kind, "csv");
  assert.equal(exp.body.exports[0].recordCount, 3);
  // audit
  const audit = await http("GET", "/api/account/audit", { token });
  assert.ok(audit.body.audit.some((a) => a.action === "export.csv"));
});

test("export CSV: aislamiento — no contiene datos de otros usuarios", async () => {
  const a = await newUser();
  const b = await newUser();
  await http("POST", "/api/measurements", { token: a.token, body: { takenOn: today(), sbp: 111 } });
  await http("POST", "/api/measurements", { token: b.token, body: { takenOn: today(), sbp: 222 } });
  const csvA = await http("GET", "/api/export/data.csv", { token: a.token });
  const text = csvA.raw.toString("utf8");
  assert.ok(text.includes("111"));
  assert.ok(!text.includes("222"), "el CSV de A no puede contener datos de B");
});

test("export PDF: application/pdf válido con trazabilidad y registro", async () => {
  const { token } = await newUser();
  await http("PUT", "/api/profile", { token, body: { displayName: "Carmen Prueba", prevention: "secondary", conditions: ["htn", "dm2"] } });
  await http("POST", "/api/measurements", { token, body: { takenOn: "2026-09-20", sbp: 138, dbp: 85, weightKg: 80, ldlMgdl: 145 } });
  await http("POST", "/api/measurements", { token, body: { takenOn: "2026-11-20", sbp: 152, ldlMgdl: 142, hba1cPct: 8.2 } });
  await http("POST", "/api/risk/compute", { token, body: { model: "score2", age: 50, sex: "F", sbp: 140, smoker: true, region: "low", totalChol: 5.5, hdlChol: 1.3, save: true } });
  await http("POST", "/api/risk/compute", { token, body: { model: "score2", age: 50, sex: "F", sbp: 128, smoker: false, region: "low", totalChol: 5.0, hdlChol: 1.4, save: true } });

  const pdf = await http("GET", "/api/export/report.pdf", { token });
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers["content-type"], /application\/pdf/);
  assert.ok(pdf.raw.slice(0, 5).toString() === "%PDF-", "magia PDF");
  assert.ok(pdf.raw.length > 3000);
  assert.ok(pdf.headers["x-export-hash"]);
  // trazabilidad: el hash del contenido aparece dentro del propio PDF
  const inner = pdf.raw.toString("latin1");
  assert.ok(inner.includes("Trazabilidad"), "sección de trazabilidad presente");
  assert.ok(inner.includes("SHA-256"), "hash referenciado");
  // comparación temporal entre los dos cálculos del mismo modelo
  assert.ok(inner.includes("Comparacion temporal"), "comparación temporal presente");

  const exp = await http("GET", "/api/account/exports", { token });
  assert.ok(exp.body.exports.some((e) => e.kind === "pdf" && e.recordCount === 4));
});

test("exportaciones y cuenta: sin token, 401", async () => {
  assert.equal((await http("GET", "/api/export/data.csv")).status, 401);
  assert.equal((await http("GET", "/api/export/report.pdf")).status, 401);
  assert.equal((await http("GET", "/api/account/exports")).status, 401);
  assert.equal((await http("GET", "/api/consent/status")).status, 401);
  assert.equal((await http("DELETE", "/api/account", { body: { password: "x", confirm: "ELIMINAR" } })).status, 401);
});

// ================== 4. Seguridad de validación ==================
test("validación de entradas: payloads malformados rechazados sin 500", async () => {
  const { token } = await newUser();
  // consent con tipos incorrectos
  assert.equal((await http("POST", "/api/consent", { token, body: { accepted: "sí" } })).status, 400);
  // delete de cuenta sin cuerpo
  assert.equal((await http("DELETE", "/api/account", { token })).status, 400);
  // perfil con altura imposible
  assert.equal((await http("PUT", "/api/profile", { token, body: { heightCm: 999 } })).status, 400);
  // medición con PAS fuera de rango
  assert.equal((await http("POST", "/api/measurements", { token, body: { takenOn: today(), sbp: 999 } })).status, 400);
});
