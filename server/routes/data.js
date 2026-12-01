// ============================================================================
// CardioRisk - Rutas: /api/profile y /api/measurements
// ============================================================================
"use strict";
const express = require("express");
const { z } = require("zod");
const { q } = require("../db");
const { requireAuth } = require("../auth");
const { asyncH, validateBody } = require("../middleware");

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "fecha en formato YYYY-MM-DD");

const profileSchema = z.object({
  displayName: z.string().trim().min(1).max(60).optional(),
  birthDate: dateStr.nullable().optional(),
  sex: z.enum(["M", "F"]).nullable().optional(),
  heightCm: z.number().min(100).max(250).nullable().optional(),
  country: z.string().length(3).nullable().optional(),
  escRegion: z.enum(["low", "moderate", "high", "very_high"]).nullable().optional(),
  prevention: z.enum(["primary", "secondary"]).optional(),
  conditions: z.array(z.enum(["htn", "dm2", "dlp", "ckd", "famhx"])).max(10).optional(),
  meds: z.array(z.enum(["bp", "statin", "aspirin", "insulin", "oa"])).max(10).optional(),
  alerts: z.object({
    bp: z.boolean(), lip: z.boolean(), a1c: z.boolean(), w: z.boolean(),
  }).optional(),
});

const measurementSchema = z.object({
  takenOn: dateStr,
  sbp: z.number().int().min(60).max(300).nullable().optional(),
  dbp: z.number().int().min(30).max(200).nullable().optional(),
  weightKg: z.number().min(25).max(400).nullable().optional(),
  ldlMgdl: z.number().int().min(10).max(500).nullable().optional(),
  hba1cPct: z.number().min(3).max(20).nullable().optional(),
  source: z.enum(["manual", "calc"]).optional(),
}).refine((m) => Object.entries(m).some(([k, v]) => !["takenOn", "source"].includes(k) && v != null), {
  message: "registra al menos un valor (PAS, PAD, peso, LDL o HbA1c)",
});

module.exports.profileRoutes = function profileRoutes(pool) {
  const r = express.Router();
  r.use(requireAuth(pool));

  r.get("/", asyncH(async (req, res) => {
    const p = await q.getProfile(pool, req.user.id);
    if (!p) return res.json({ profile: null });
    res.json({
      profile: {
        birthDate: p.birth_date ? (typeof p.birth_date === "string" ? p.birth_date : p.birth_date.toISOString().slice(0, 10)) : null,
        sex: p.sex, heightCm: p.height_cm ? Number(p.height_cm) : null,
        country: p.country, escRegion: p.esc_region, prevention: p.prevention,
        conditions: p.conditions, meds: p.meds, alerts: p.alerts_config,
        updatedAt: p.updated_at,
      },
    });
  }));

  r.put("/", validateBody(profileSchema), asyncH(async (req, res) => {
    // displayName pertenece a users: se actualiza si viene
    if (req.body.displayName) {
      await pool.query(`UPDATE users SET display_name = $1, updated_at = now() WHERE id = $2`,
        [req.body.displayName.slice(0, 60), req.user.id]);
    }
    const p = await q.upsertProfile(pool, req.user.id, req.body);
    res.json({
      profile: {
        birthDate: p.birth_date ? (typeof p.birth_date === "string" ? p.birth_date : p.birth_date.toISOString().slice(0, 10)) : null,
        sex: p.sex, heightCm: p.height_cm ? Number(p.height_cm) : null,
        country: p.country, escRegion: p.esc_region, prevention: p.prevention,
        conditions: p.conditions, meds: p.meds, alerts: p.alerts_config,
        updatedAt: p.updated_at,
      },
    });
  }));

  return r;
};

module.exports.measurementRoutes = function measurementRoutes(pool) {
  const r = express.Router();
  r.use(requireAuth(pool));

  // pg devuelve DATE como Date; serializar siempre como YYYY-MM-DD
  const dateOnly = (d) => (d == null ? null : (typeof d === "string" ? d : d.toISOString().slice(0, 10)));

  r.get("/", asyncH(async (req, res) => {
    const limit = Math.min(parseInt(req.query.limit || "365", 10) || 365, 1000);
    const rows = await q.listMeasurements(pool, req.user.id, limit);
    res.json({
      measurements: rows.map((m) => ({
        id: m.id, takenOn: dateOnly(m.taken_on), sbp: m.sbp, dbp: m.dbp,
        weightKg: m.weight_kg != null ? Number(m.weight_kg) : null,
        ldlMgdl: m.ldl_mgdl, hba1cPct: m.hba1c_pct != null ? Number(m.hba1c_pct) : null,
        source: m.source, createdAt: m.created_at,
      })),
    });
  }));

  r.post("/", validateBody(measurementSchema), asyncH(async (req, res) => {
    const m = await q.upsertMeasurement(pool, req.user.id, req.body);
    res.status(201).json({
      measurement: {
        id: m.id, takenOn: dateOnly(m.taken_on), sbp: m.sbp, dbp: m.dbp,
        weightKg: m.weight_kg != null ? Number(m.weight_kg) : null,
        ldlMgdl: m.ldl_mgdl, hba1cPct: m.hba1c_pct != null ? Number(m.hba1c_pct) : null,
        source: m.source,
      },
    });
  }));

  r.delete("/:id", asyncH(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "id invalido" });
    const deleted = await q.deleteMeasurement(pool, req.user.id, id);
    if (!deleted) return res.status(404).json({ error: "medicion no encontrada" });
    res.json({ ok: true });
  }));

  return r;
};
