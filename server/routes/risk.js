// ============================================================================
// CardioRisk - Rutas: /api/risk (calculo server-side + historial) y /api/alerts
// ============================================================================
"use strict";
const express = require("express");
const { z } = require("zod");
const { q } = require("../db");
const { requireAuth } = require("../auth");
const { asyncH, validateBody } = require("../middleware");
const { compute, CalcError, MODELS } = require("../engine/service");

const riskInputSchema = z.object({
  model: z.enum(["score2", "score2_op", "who_lab", "who_nonlab", "ascvd", "frs"]),
  age: z.number().int().min(18).max(99),
  sex: z.enum(["M", "F"]),
  sbp: z.number().min(60).max(300),
  smoker: z.boolean(),
  diabetes: z.boolean().optional().default(false),
  bpTreated: z.boolean().optional().default(false),
  race: z.enum(["white", "aa"]).optional().default("white"),
  region: z.enum(["low", "moderate", "high", "very_high"]).optional().default("moderate"),
  country: z.string().length(3).nullable().optional(),
  unit: z.enum(["mmol", "mgdl"]).optional().default("mmol"),
  totalChol: z.number().min(1).max(600).nullable().optional(),
  hdlChol: z.number().min(0.3).max(200).nullable().optional(),
  ldlChol: z.number().min(0.3).max(400).nullable().optional(),
  bmi: z.number().min(10).max(80).nullable().optional(),
  save: z.boolean().optional().default(false),
  takenOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  alsoLog: z.boolean().optional().default(false), // guardar PAS/LDL en bitacora
});

// comparativa: ejecuta los demas modelos validos para el perfil
function comparative(p) {
  const out = [];
  for (const key of Object.keys(MODELS)) {
    if (key === p.model) continue;
    const def = MODELS[key];
    if (p.age < def.ages[0] || p.age > def.ages[1]) continue;
    if (def.needs.includes("tc") && p.totalChol == null) continue;
    if (def.needs.includes("hdl") && p.hdlChol == null) continue;
    if (def.needs.includes("bmi") && p.bmi == null) continue;
    if ((key === "who_lab" || key === "who_nonlab") && !p.country) continue;
    try {
      out.push(compute(key, p));
    } catch { /* inputs de otro modelo fuera de rango: se omite */ }
  }
  return out;
}

module.exports = function riskRoutes(pool) {
  const r = express.Router();
  r.use(requireAuth(pool));

  // ---- POST /api/risk/compute: calculo autoritativo en servidor ----
  r.post("/compute", validateBody(riskInputSchema), asyncH(async (req, res) => {
    const body = req.body;
    const result = compute(body.model, body);
    const compare = comparative(body);
    let saved = null;

    if (body.save) {
      saved = await q.insertRiskAssessment(pool, req.user.id, result);
      if (body.alsoLog) {
        await q.upsertMeasurement(pool, req.user.id, {
          takenOn: body.takenOn || new Date().toISOString().slice(0, 10),
          sbp: body.sbp ?? null, dbp: null, weightKg: null,
          ldlMgdl: body.ldlChol != null ? Math.round(body.ldlChol * (body.unit === "mgdl" ? 1 : 38.669924)) : null,
          hba1cPct: null, source: "calc",
        });
      }
    }
    res.json({ result, comparative: compare, saved: saved ? { id: saved.id } : null });
  }));

  // ---- GET /api/risk/history: historial de calculos ----
  r.get("/history", asyncH(async (req, res) => {
    const limit = Math.min(parseInt(req.query.limit || "50", 10) || 50, 200);
    const rows = await q.listRiskAssessments(pool, req.user.id, limit);
    res.json({
      assessments: rows.map((a) => ({
        id: a.id, model: a.model, riskPct: Number(a.risk_pct), category: a.category,
        inputs: a.inputs, engineVersion: a.engine_version, createdAt: a.created_at,
      })),
    });
  }));

  // ---- GET /api/risk/models: metadatos de modelos (para el frontend) ----
  r.get("/models", (_req, res) => {
    res.json({ models: MODELS });
  });

  return r;
};
