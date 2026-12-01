// ============================================================================
// CardioRisk - Pruebas de integracion reales contra PostgreSQL + API HTTP
// Ejecutar: node --test tests/   (requiere PostgreSQL en PGPORT, BD de tests)
// ============================================================================
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("node:child_process");

process.env.NODE_ENV = "test";
process.env.PGPORT = process.env.PGPORT || "5433";
process.env.PGUSER = process.env.PGUSER || "cardiorisk";
process.env.PGDATABASE = process.env.PGDATABASE_TEST || "cardiorisk_test";
process.env.JWT_SECRET = "test-secret-32-chars-minimum-abcdefgh";
process.env.PORT = "0";
// esta suite usa PG* (modo local): blindar contra una DATABASE_URL heredada del entorno
delete process.env.DATABASE_URL;

const { createPool, migrate, q } = require("../server/db");
const { buildApp } = require("../server");

let pool, server, baseUrl, http;

// cliente HTTP minimo sin dependencias externas
function makeClient(baseUrlStr) {
  const { request } = require("node:http");
  return function call(method, path, { body, token } = {}) {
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
        let buf = "";
        res.on("data", (c) => buf += c);
        res.on("end", () => {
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
  // BD de tests limpia (recrear): el pool admin se conecta SIEMPRE a 'postgres'
  const admin = new (require("pg").Pool)({
    host: process.env.PGHOST || "127.0.0.1", port: parseInt(process.env.PGPORT, 10),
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
  console.log(`[tests] API en ${baseUrl} (BD ${process.env.PGDATABASE})`);
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (pool) await pool.end();
});

// ======================= helpers =======================
const rnd = () => "u" + Math.random().toString(36).slice(2, 10);
async function newUser() {
  const u = rnd();
  const r = await http("POST", "/api/auth/register", {
    body: { username: u, displayName: "Test " + u, password: "clave-segura-123" },
  });
  assert.equal(r.status, 201, "registro debe devolver 201");
  return r.body;
}

// ======================= 1. Salud =======================
test("GET /api/health responde ok con BD arriba", async () => {
  const r = await http("GET", "/api/health");
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "ok");
  assert.equal(r.body.db, "up");
  assert.ok(r.body.dbLatencyMs < 500);
});

// ======================= 2. Auth =======================
test("registro + login + /me + logout con sesion revocada", async () => {
  const reg = await newUser();
  assert.ok(reg.token && reg.user.id);

  // login correcto
  const li = await http("POST", "/api/auth/login", {
    body: { username: reg.user.username, password: "clave-segura-123" },
  });
  assert.equal(li.status, 200);
  assert.ok(li.body.token);

  // /me con token valido
  const me = await http("GET", "/api/auth/me", { token: li.body.token });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.username, reg.user.username);

  // contrasena incorrecta
  const bad = await http("POST", "/api/auth/login", {
    body: { username: reg.user.username, password: "incorrecta-999" },
  });
  assert.equal(bad.status, 401);

  // logout revoca el token
  const lo = await http("POST", "/api/auth/logout", { token: li.body.token });
  assert.equal(lo.status, 200);
  const me2 = await http("GET", "/api/auth/me", { token: li.body.token });
  assert.equal(me2.status, 401, "token revocado debe dar 401");
});

test("registro duplicado da 409 y contrasena corta da 400", async () => {
  const u = rnd();
  await http("POST", "/api/auth/register", {
    body: { username: u, displayName: "X", password: "clave-segura-123" },
  });
  const dup = await http("POST", "/api/auth/register", {
    body: { username: u, displayName: "X", password: "clave-segura-123" },
  });
  assert.equal(dup.status, 409);

  const short = await http("POST", "/api/auth/register", {
    body: { username: rnd(), displayName: "X", password: "corta" },
  });
  assert.equal(short.status, 400);
});

test("sin token, las rutas privadas dan 401", async () => {
  assert.equal((await http("GET", "/api/profile")).status, 401);
  assert.equal((await http("GET", "/api/measurements")).status, 401);
  assert.equal((await http("GET", "/api/risk/history")).status, 401);
  assert.equal((await http("GET", "/api/alerts")).status, 401);
});

// ======================= 3. Perfil =======================
test("PUT/GET perfil persiste en PostgreSQL", async () => {
  const { token } = await newUser();
  const put = await http("PUT", "/api/profile", {
    token,
    body: {
      displayName: "Maria Test", birthDate: "1976-04-12", sex: "F", heightCm: 162,
      country: "PER", prevention: "secondary", conditions: ["htn", "dm2"], meds: ["statin"],
      alerts: { bp: true, lip: true, a1c: true, w: false },
    },
  });
  assert.equal(put.status, 200);
  assert.equal(put.body.profile.prevention, "secondary");
  assert.deepEqual(put.body.profile.conditions, ["htn", "dm2"]);

  const get = await http("GET", "/api/profile", { token });
  assert.equal(get.body.profile.heightCm, 162);
  assert.equal(get.body.profile.displayName || "Maria Test", "Maria Test");

  // verificacion directa en la BD (persistencia real)
  const dbUser = await pool.query(
    `SELECT p.*, u.display_name FROM profiles p JOIN users u ON u.id = p.user_id
     WHERE u.display_name = 'Maria Test'`);
  assert.equal(dbUser.rows.length, 1, "perfil debe existir en PostgreSQL");
  assert.equal(dbUser.rows[0].prevention, "secondary");
});

// ======================= 4. Mediciones =======================
test("POST/GET/DELETE mediciones con upsert por fecha", async () => {
  const { token, user } = await newUser();
  const r1 = await http("POST", "/api/measurements", {
    token, body: { takenOn: "2026-11-20", sbp: 138, dbp: 85, weightKg: 80, ldlMgdl: 145 },
  });
  assert.equal(r1.status, 201);

  // misma fecha + fuente: hace upsert (actualiza PAS, mantiene resto)
  const r2 = await http("POST", "/api/measurements", {
    token, body: { takenOn: "2026-11-20", sbp: 132 },
  });
  assert.equal(r2.status, 201);
  assert.equal(r2.body.measurement.sbp, 132);
  assert.equal(r2.body.measurement.ldlMgdl, 145, "LDL debe conservarse en upsert");

  // segunda medicion
  await http("POST", "/api/measurements", {
    token, body: { takenOn: "2026-11-25", sbp: 128, dbp: 80, weightKg: 79, hba1cPct: 5.6 },
  });

  const list = await http("GET", "/api/measurements", { token });
  assert.equal(list.body.measurements.length, 2);
  assert.equal(list.body.measurements[0].takenOn, "2026-11-25", "orden DESC");

  // sin valores -> 400
  const empty = await http("POST", "/api/measurements", { token, body: { takenOn: "2026-11-26" } });
  assert.equal(empty.status, 400);

  // delete
  const del = await http("DELETE", `/api/measurements/${list.body.measurements[0].id}`, { token });
  assert.equal(del.status, 200);
  const after = await http("GET", "/api/measurements", { token });
  assert.equal(after.body.measurements.length, 1);

  // aislamiento entre usuarios
  const other = await newUser();
  const otherList = await http("GET", "/api/measurements", { token: other.token });
  assert.equal(otherList.body.measurements.length, 0, "otro usuario no ve mis mediciones");
});

// ======================= 5. Calculo de riesgo (servidor) =======================
test("POST /api/risk/compute SCORE2 reproduce el vector del paper (4.2%)", async () => {
  const { token } = await newUser();
  const r = await http("POST", "/api/risk/compute", {
    token,
    body: {
      model: "score2", age: 50, sex: "F", sbp: 140, smoker: true, diabetes: false,
      region: "low", totalChol: 5.5, hdlChol: 1.3,
    },
  });
  assert.equal(r.status, 200);
  assert.ok(Math.abs(r.body.result.riskPct - 4.22) < 0.05, `esperado ~4.22, got ${r.body.result.riskPct}`);
  assert.equal(r.body.result.category, "lm");
  assert.ok(r.body.comparative.length >= 2, "debe incluir comparativa");
});

test("compute con save persiste en risk_assessments y alimenta bitacora", async () => {
  const { token } = await newUser();
  const r = await http("POST", "/api/risk/compute", {
    token,
    body: {
      model: "who_nonlab", age: 60, sex: "M", sbp: 140, smoker: false, country: "MEX",
      bmi: 27, save: true, alsoLog: true, takenOn: "2026-11-25",
    },
  });
  assert.equal(r.status, 200);
  assert.ok(r.body.saved && r.body.saved.id, "debe devolver id del calculo guardado");
  // valor de referencia validado (MEX hombre 60 IMC27 = 6.38%)
  assert.ok(Math.abs(r.body.result.riskPct - 6.38) < 0.06, `esperado ~6.38, got ${r.body.result.riskPct}`);

  const hist = await http("GET", "/api/risk/history", { token });
  assert.equal(hist.body.assessments.length, 1);
  assert.equal(hist.body.assessments[0].model, "WHO_NONLAB");

  const meas = await http("GET", "/api/measurements", { token });
  assert.equal(meas.body.measurements.length, 1, "alsoLog debe crear medicion");
  assert.equal(meas.body.measurements[0].sbp, 140);
  assert.equal(meas.body.measurements[0].source, "calc");
});

test("compute rechaza inputs fuera de rango (422) y modelo desconocido (400)", async () => {
  const { token } = await newUser();
  const bad1 = await http("POST", "/api/risk/compute", {
    token, body: { model: "ascvd", age: 50, sex: "F", sbp: 140, smoker: false, diabetes: false, totalChol: 2.5, hdlChol: 1.0 },
  });
  assert.equal(bad1.status, 422, "PCE exige CT 130-320 mg/dL");

  const bad2 = await http("POST", "/api/risk/compute", {
    token, body: { model: "score2", age: 30, sex: "F", sbp: 140, smoker: false, diabetes: false, totalChol: 5.5, hdlChol: 1.3 },
  });
  assert.equal(bad2.status, 422, "SCORE2 exige 40-69");

  const bad3 = await http("POST", "/api/risk/compute", {
    token, body: { model: "inventado", age: 50, sex: "F", sbp: 140, smoker: false, diabetes: false },
  });
  assert.equal(bad3.status, 400);
});

test("unidades mg/dL producen el mismo resultado que mmol/L", async () => {
  const { token } = await newUser();
  const base = { model: "score2", age: 55, sex: "M", sbp: 130, smoker: false, diabetes: false, region: "moderate" };
  const mmol = await http("POST", "/api/risk/compute", {
    token, body: { ...base, totalChol: 5.2, hdlChol: 1.3, unit: "mmol" },
  });
  const mgdl = await http("POST", "/api/risk/compute", {
    token, body: { ...base, totalChol: 5.2 * 38.669924, hdlChol: 1.3 * 38.669924, unit: "mgdl" },
  });
  assert.ok(Math.abs(mmol.body.result.riskPct - mgdl.body.result.riskPct) < 0.02,
    `mmol=${mmol.body.result.riskPct} vs mgdl=${mgdl.body.result.riskPct}`);
});

// ======================= 6. Alertas =======================
test("GET /api/alerts genera alertas segun guias (PA alta, LDL sobre meta)", async () => {
  const { token } = await newUser();
  // perfil + mediciones de riesgo
  await http("PUT", "/api/profile", {
    token, body: { prevention: "secondary", conditions: ["dm2"], country: "PER" },
  });
  await http("POST", "/api/measurements", {
    token, body: { takenOn: todayISO(), sbp: 152, dbp: 95, ldlMgdl: 142, hba1cPct: 8.2 },
  });
  const r = await http("GET", "/api/alerts", { token });
  assert.equal(r.status, 200);
  const codes = r.body.alerts.map((a) => a.code);
  assert.ok(codes.includes("BP_HIGH"), "PAS 152 debe generar BP_HIGH: " + codes);
  assert.ok(codes.includes("LDL_ABOVE_GOAL"), "LDL 142 con prevencion secundaria (meta 55)");
  assert.ok(codes.includes("A1C_HIGH"), "HbA1c 8.2 con diabetes");
  assert.ok(codes.includes("SECONDARY_GOALS"), "prevencion secundaria");
  // cada alerta con fuente cita su guia
  for (const a of r.body.alerts) if (["BP_HIGH", "LDL_ABOVE_GOAL"].includes(a.code)) assert.ok(a.source.length > 5);
});

test("alerta de crisis con PAS >= 180", async () => {
  const { token } = await newUser();
  await http("POST", "/api/measurements", { token, body: { takenOn: todayISO(), sbp: 185, dbp: 115 } });
  const r = await http("GET", "/api/alerts", { token });
  assert.ok(r.body.alerts.some((a) => a.code === "BP_CRISIS" && a.level === "danger"));
});

test("regresion: alerts no falla cuando hay calculos guardados (createdAt de BD)", async () => {
  // bug real encontrado en produccion: assessments llegan con created_at (snake_case)
  const { token } = await newUser();
  await http("POST", "/api/risk/compute", {
    token,
    body: { model: "score2", age: 55, sex: "M", sbp: 130, smoker: false, region: "moderate",
            totalChol: 5.2, hdlChol: 1.3, save: true },
  });
  const r = await http("GET", "/api/alerts", { token });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.alerts));
});

// ======================= 7. Educacion y meta =======================
test("GET /api/education sirve los 6 temas y /api/meta/who-countries lista paises", async () => {
  const ed = await http("GET", "/api/education?full=1");
  assert.equal(ed.status, 200);
  assert.equal(ed.body.topics.length, 6);
  assert.ok(ed.body.topics.every((t) => t.article.length > 1000));

  const meta = await http("GET", "/api/meta/who-countries");
  assert.equal(meta.status, 200);
  assert.ok(Object.keys(meta.body.countries).length >= 30);
  assert.equal(meta.body.countryRegion.MEX, "central_latin_america");
  assert.equal(meta.body.countryRegion.ARG, "southern_latin_america");
});

// ======================= 8. Seguridad HTTP =======================
test("cabeceras de seguridad presentes y 404 de API controlado", async () => {
  const r = await http("GET", "/api/health");
  assert.ok(r.headers["x-content-type-options"]);
  assert.ok(r.headers["x-frame-options"] || r.headers["content-security-policy"]);
  const nf = await http("GET", "/api/noexiste");
  assert.equal(nf.status, 404);
  assert.ok(nf.body.error);
});

test("rate limit de auth se activa tras muchos intentos", async () => {
  // 30 intentos fallidos -> 429
  let got429 = false;
  for (let i = 0; i < 35; i++) {
    const r = await http("POST", "/api/auth/login", {
      body: { username: rnd(), password: "no-existe-123" },
    });
    if (r.status === 429) { got429 = true; break; }
  }
  assert.ok(got429, "el limitador debe activarse");
});

function todayISO() { return new Date().toISOString().slice(0, 10); }
