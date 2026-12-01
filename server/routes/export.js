// ============================================================================
// CardioRisk - Rutas: /api/export (CSV de datos + informe PDF trazable)
// Fase 6 del roadmap: informes y exportación con control de datos exportados
// ============================================================================
"use strict";
const express = require("express");
const crypto = require("node:crypto");
const { q } = require("../db");
const { requireAuth } = require("../auth");
const { asyncH } = require("../middleware");
const { buildReportPdf } = require("../services/report");

// CSV seguro: campos entre comillas, comillas internas duplicadas, BOM UTF-8 para Excel
function toCsv(rows) {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const escCell = (v) => {
    if (v == null) return "";
    const s = String(v).replace(/"/g, '""');
    return /[",\n;]/.test(s) ? `"${s}"` : s;
  };
  return cols.join(",") + "\n" +
    rows.map((r) => cols.map((c) => escCell(r[c])).join(",")).join("\n");
}

module.exports = function exportRoutes(pool) {
  const r = express.Router();
  r.use(requireAuth(pool));

  // ---- GET /api/export/data.csv: bitácora + cálculos del usuario ----
  r.get("/data.csv", asyncH(async (req, res) => {
    const [profile, meas, asse] = await Promise.all([
      q.getProfile(pool, req.user.id),
      q.listMeasurements(pool, req.user.id, 5000),
      q.listRiskAssessments(pool, req.user.id, 1000),
    ]);
    const rows = [
      ...meas.map((m) => ({
        tipo: "medicion", fecha: typeof m.taken_on === "string" ? m.taken_on : m.taken_on.toISOString().slice(0, 10),
        pas_mmhg: m.sbp ?? "", pad_mmhg: m.dbp ?? "", peso_kg: m.weight_kg ?? "",
        ldl_mgdl: m.ldl_mgdl ?? "", hba1c_pct: m.hba1c_pct ?? "", fuente: m.source,
      })),
      ...asse.map((a) => ({
        tipo: "calculo", fecha: a.created_at.toISOString().slice(0, 10),
        pas_mmhg: "", pad_mmhg: "", peso_kg: "", ldl_mgdl: "", hba1c_pct: "",
        fuente: `${a.model}=${Number(a.risk_pct).toFixed(2)}% (${a.category}, motor v${a.engine_version})`,
      })),
    ];
    const csv = toCsv(rows);
    const hash = crypto.createHash("sha256").update(csv).digest("hex");
    await q.logExport(pool, req.user.id, { kind: "csv", fileHash: hash, recordCount: rows.length });
    await q.audit(pool, req.user.id, req.user.username, "export.csv", "user", req.user.id, { records: rows.length });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="cardiorisk_datos.csv"');
    res.setHeader("X-Export-Hash", hash);
    res.send("\uFEFF" + csv); // BOM para que Excel respete UTF-8
  }));

  // ---- GET /api/export/report.pdf: informe clínico trazable ----
  r.get("/report.pdf", asyncH(async (req, res) => {
    const [user, profile, meas, asse] = await Promise.all([
      q.getUserById(pool, req.user.id),
      q.getProfile(pool, req.user.id),
      q.listMeasurements(pool, req.user.id, 2000),
      q.listRiskAssessments(pool, req.user.id, 200),
    ]);
    const pdf = buildReportPdf({
      user, profile,
      measurements: meas.map((m) => ({
        takenOn: typeof m.taken_on === "string" ? m.taken_on : m.taken_on.toISOString().slice(0, 10),
        sbp: m.sbp, dbp: m.dbp, weightKg: m.weight_kg != null ? Number(m.weight_kg) : null,
        ldlMgdl: m.ldl_mgdl, hba1cPct: m.hba1c_pct != null ? Number(m.hba1c_pct) : null,
      })),
      assessments: asse.map((a) => ({
        model: a.model, riskPct: Number(a.risk_pct), category: a.category,
        engineVersion: a.engine_version, createdAt: a.created_at,
      })),
    });
    const hash = crypto.createHash("sha256").update(pdf).digest("hex");
    await q.logExport(pool, req.user.id, { kind: "pdf", fileHash: hash, recordCount: meas.length + asse.length });
    await q.audit(pool, req.user.id, req.user.username, "export.pdf", "user", req.user.id, { records: meas.length + asse.length });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'attachment; filename="cardiorisk_informe.pdf"');
    res.setHeader("X-Export-Hash", hash);
    res.send(pdf);
  }));

  return r;
};
