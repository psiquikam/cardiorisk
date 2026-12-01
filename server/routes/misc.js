// ============================================================================
// CardioRisk - Rutas: /api/alerts, /api/education, /api/meta, /api/health
// ============================================================================
"use strict";
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const { q } = require("../db");
const { requireAuth } = require("../auth");
const { asyncH } = require("../middleware");
const { buildAlerts } = require("../services/alerts");

// contenido educativo: compartido con el frontend desde una fuente unica
const EDU_PATH = path.join(__dirname, "..", "..", "web", "edu-content.json");

module.exports = function miscRoutes(pool) {
  const r = express.Router();

  // ---- GET /api/alerts: alertas personalizadas (perfil + mediciones + calculos) ----
  r.get("/alerts", requireAuth(pool), asyncH(async (req, res) => {
    const [profile, measurements, assessments] = await Promise.all([
      q.getProfile(pool, req.user.id),
      q.listMeasurements(pool, req.user.id, 365),
      q.listRiskAssessments(pool, req.user.id, 10),
    ]);
    // normalizar filas de BD (taken_on: Date -> takenOn: 'YYYY-MM-DD') para el servicio
    const meas = measurements.map((m) => ({
      takenOn: m.taken_on ? (typeof m.taken_on === "string" ? m.taken_on : m.taken_on.toISOString().slice(0, 10)) : null,
      sbp: m.sbp, dbp: m.dbp, weightKg: m.weight_kg != null ? Number(m.weight_kg) : null,
      ldlMgdl: m.ldl_mgdl, hba1cPct: m.hba1c_pct != null ? Number(m.hba1c_pct) : null,
    }));
    const alerts = buildAlerts(profile, meas, assessments);
    res.json({ alerts, generatedAt: new Date().toISOString() });
  }));

  // ---- GET /api/education: temas del centro educativo ----
  r.get("/education", (req, res, next) => {
    try {
      const raw = fs.readFileSync(EDU_PATH, "utf8");
      const topics = JSON.parse(raw);
      const withBody = req.query.full === "1";
      res.json({
        topics: topics.map((t) => withBody ? t : { id: t.id, icon: t.icon, title: t.title, desc: t.desc, mins: t.mins }),
      });
    } catch {
      next(new Error("contenido educativo no disponible"));
    }
  });

  // ---- GET /api/meta/who-countries: paises y regiones OMS para el frontend ----
  r.get("/meta/who-countries", (_req, res) => {
    // who_data.js define globalThis.WHO_COUNTRY_REGION / WHO_COUNTRY_ES / WHO_REGION_ES
    require("../engine/who_data.js");
    res.json({
      countries: globalThis.WHO_COUNTRY_ES,
      countryRegion: globalThis.WHO_COUNTRY_REGION,
    });
  });

  return r;
};
