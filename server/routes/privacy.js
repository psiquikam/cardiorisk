// ============================================================================
// CardioRisk - Rutas: /api/consent y /api/account (privacidad y control de datos)
// Fase 2 del roadmap: retiro del consentimiento y borado de cuenta
// ============================================================================
"use strict";
const express = require("express");
const crypto = require("node:crypto");
const { z } = require("zod");
const { q } = require("../db");
const { hashPassword, verifyPassword, requireAuth, revokeAllUserSessions } = require("../auth");
const { asyncH, validateBody } = require("../middleware");

// Versión y texto del consentimiento informado (tratamiento de datos de salud)
const CONSENT_VERSION = "1.0";
const CONSENT_TEXT = [
  "CONSENTIMIENTO INFORMADO PARA EL TRATAMIENTO DE DATOS PERSONALES Y DE SALUD — CardioRisk v1.0",
  "",
  "1. Finalidad: CardioRisk almacena los datos que registras (perfil clínico, mediciones y cálculos de riesgo)",
  "   con la única finalidad de mostrarte tu evolución cardiovascular y generarte alertas educativas.",
  "2. Datos almacenados: nombre para mostrar, usuario, perfil clínico, mediciones (presión, peso, LDL, HbA1c)",
  "   y resultados de cálculos. No se comparten con terceros ni se usan para publicidad.",
  "3. Tus derechos: puedes exportar tus datos (CSV/PDF) en cualquier momento y retirar este consentimiento.",
  "   Al retirarlo, la aplicación deja de procesar tus datos y puedes eliminar tu cuenta y todo su contenido.",
  "4. Naturaleza educativa: CardioRisk no diagnostica ni prescribe; no sustituye la consulta médica.",
  "5. Este consentimiento puede retirarse en cualquier momento desde Perfil → Privacidad, sin justificación.",
].join("\n");
const CONSENT_TEXT_SHA = crypto.createHash("sha256").update(CONSENT_TEXT).digest("hex");

const grantSchema = z.object({ accepted: z.literal(true) });
const deleteAccountSchema = z.object({ password: z.string().min(1), confirm: z.literal("ELIMINAR") });

// IP seudonimizada: nunca se guarda en claro
function hashIp(ip) {
  if (!ip) return null;
  return crypto.createHash("sha256").update(String(ip) + "::cardiorisk-salt").digest("hex").slice(0, 24);
}

module.exports = function privacyRoutes(pool) {
  const r = express.Router();

  // ---- estado del consentimiento (público para el usuario autenticado) ----
  r.get("/status", requireAuth(pool), asyncH(async (req, res) => {
    const c = await q.currentConsent(pool, req.user.id);
    res.json({
      consent: c ? {
        version: c.version, textSha: c.text_sha,
        grantedAt: c.granted_at, revokedAt: c.revoked_at,
      } : null,
      text: CONSENT_TEXT, textSha: CONSENT_TEXT_SHA, version: CONSENT_VERSION,
    });
  }));

  // ---- otorgar consentimiento ----
  r.post("/", requireAuth(pool), validateBody(grantSchema), asyncH(async (req, res) => {
    const c = await q.grantConsent(pool, req.user.id, {
      version: CONSENT_VERSION,
      textSha: CONSENT_TEXT_SHA,
      ipHash: hashIp(req.ip),
      userAgent: String(req.headers["user-agent"] || "").slice(0, 120),
    });
    await q.audit(pool, req.user.id, req.user.username, "consent.grant", "consent", c.id, { version: CONSENT_VERSION });
    res.status(201).json({ consent: { version: c.version, grantedAt: c.granted_at } });
  }));

  // ---- RETIRO del consentimiento ----
  r.delete("/", requireAuth(pool), asyncH(async (req, res) => {
    const c = await q.revokeConsent(pool, req.user.id);
    if (!c) return res.status(404).json({ error: "No hay consentimiento vigente que retirar" });
    await q.audit(pool, req.user.id, req.user.username, "consent.revoke", "consent", c.id, { version: c.version });
    res.json({ ok: true, revokedAt: c.revoked_at,
      notice: "Consentimiento retirado. Puedes eliminar tu cuenta y todos tus datos desde esta misma sección." });
  }));

  // ---- historial de consentimientos ----
  r.get("/history", requireAuth(pool), asyncH(async (req, res) => {
    const rows = await q.consentHistory(pool, req.user.id);
    res.json({ history: rows.map((c) => ({
      id: c.id, version: c.version, grantedAt: c.granted_at, revokedAt: c.revoked_at,
    })) });
  }));

  return r;
};

// ---- /api/account: borrado de cuenta + auditoría + exportaciones registradas ----
module.exports.accountRoutes = function accountRoutes(pool) {
  const r = express.Router();
  r.use(requireAuth(pool));

  // Mis exportaciones registradas (control de datos exportados)
  r.get("/exports", asyncH(async (req, res) => {
    const rows = await q.listExports(pool, req.user.id);
    res.json({ exports: rows.map((e) => ({
      id: e.id, kind: e.kind, fileHash: e.file_hash, recordCount: e.record_count, createdAt: e.created_at,
    })) });
  }));

  // Mi pista de auditoría (trazabilidad de acciones sobre mis datos)
  r.get("/audit", asyncH(async (req, res) => {
    const rows = await q.listAudit(pool, req.user.id);
    res.json({ audit: rows.map((a) => ({
      action: a.action, entity: a.entity, entityId: a.entity_id, meta: a.meta, createdAt: a.created_at,
    })) });
  }));

  // Eliminar cuenta: requiere contraseña + confirmación escrita; revoca sesiones y borra en cascada
  r.delete("/", validateBody(deleteAccountSchema), asyncH(async (req, res) => {
    const user = await q.getUserByUsername(pool, req.user.username);
    if (!user || !verifyPassword(req.body.password, user.password_hash)) {
      return res.status(401).json({ error: "Contraseña incorrecta" });
    }
    const counts = {};
    counts.measurements = (await pool.query(`SELECT count(*)::int n FROM measurements WHERE user_id=$1`, [req.user.id])).rows[0].n;
    counts.assessments = (await pool.query(`SELECT count(*)::int n FROM risk_assessments WHERE user_id=$1`, [req.user.id])).rows[0].n;
    // auditoría ANTES del borrado (la FK se anula con ON DELETE SET NULL)
    await q.audit(pool, req.user.id, req.user.username, "account.delete", "user", req.user.id, { deleted: counts });
    await revokeAllUserSessions(pool, req.user.id);
    await pool.query(`DELETE FROM users WHERE id = $1`, [req.user.id]);
    res.json({ ok: true, deleted: counts,
      notice: "Cuenta eliminada con todas sus mediciones, cálculos y sesiones. La pista de auditoría conserva solo registros seudonimizados." });
  }));

  return r;
};
