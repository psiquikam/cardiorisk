// ============================================================================
// CardioRisk - Servicio de calculo de riesgo (capa de dominio)
// Envuelve el motor validado (30/30 pruebas contra papers) con:
// normalizacion de unidades, validacion de rangos por modelo y versionado.
// ============================================================================
"use strict";
require("./who_data.js"); // globalThis.WHO_*
const E = require("./calc_engine.js");

const ENGINE_VERSION = "1.0.0";

const MODELS = {
  score2: { code: "SCORE2", ages: [40, 69], needs: ["tc", "hdl"] },
  score2_op: { code: "SCORE2-OP", ages: [70, 89], needs: ["tc", "hdl"] },
  who_lab: { code: "WHO_LAB", ages: [40, 80], needs: ["tc"] },
  who_nonlab: { code: "WHO_NONLAB", ages: [40, 80], needs: ["bmi"] },
  ascvd: { code: "PCE", ages: [40, 79], needs: ["tc", "hdl"] },
  frs: { code: "FRS", ages: [30, 74], needs: ["tc", "hdl"] },
};

const MGDL_PER_MMOL = 38.669924;

class CalcError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "CalcError";
    this.details = details;
  }
}

// entrada canonical (todo en mmol/L); convierte mg/dL si viene unit:'mgdl'
function normalizeInputs(raw) {
  const unit = raw.unit === "mgdl" ? "mgdl" : "mmol";
  const conv = (v) => (unit === "mgdl" && v != null ? v / MGDL_PER_MMOL : v);
  return {
    age: raw.age,
    sex: raw.sex === "M" ? "M" : "F",
    sbp: raw.sbp,
    smoker: !!raw.smoker,
    diabetes: !!raw.diabetes,
    bpTreated: !!raw.bpTreated,
    race: raw.race === "aa" ? "aa" : "white",
    region: ["low", "moderate", "high", "very_high"].includes(raw.region) ? raw.region : "moderate",
    country: raw.country || null,
    totalChol: conv(raw.totalChol),
    hdlChol: conv(raw.hdlChol),
    ldlChol: conv(raw.ldlChol ?? null),
    bmi: raw.bmi ?? null,
  };
}

function validate(p, model) {
  const def = MODELS[model];
  if (!def) throw new CalcError(`Modelo desconocido: ${model}`);
  const errs = [];
  if (!Number.isInteger(p.age) || p.age < 18 || p.age > 99) errs.push("edad entera 18-99");
  if (p.age < def.ages[0] || p.age > def.ages[1])
    errs.push(`${def.code} valida entre ${def.ages[0]} y ${def.ages[1]} anos`);
  if (!(p.sbp >= 70 && p.sbp <= 260)) errs.push("PAS 70-260 mmHg");
  if (def.needs.includes("tc") && !(p.totalChol >= 2 && p.totalChol <= 15))
    errs.push("colesterol total 2-15 mmol/L (77-580 mg/dL)");
  if (def.needs.includes("hdl") && !(p.hdlChol >= 0.4 && p.hdlChol <= 5))
    errs.push("HDL 0.4-5 mmol/L (15-193 mg/dL)");
  if (def.needs.includes("bmi") && !(p.bmi >= 12 && p.bmi <= 60))
    errs.push("IMC 12-60 kg/m2");
  if ((model === "who_lab" || model === "who_nonlab") && !p.country)
    errs.push("pais requerido para OMS 2019");
  if (model === "ascvd") {
    if (p.totalChol != null) {
      const mg = p.totalChol * MGDL_PER_MMOL;
      if (mg < 130 || mg > 320) errs.push("PCE requiere colesterol total 130-320 mg/dL");
    }
    if (p.hdlChol != null) {
      const mg = p.hdlChol * MGDL_PER_MMOL;
      if (mg < 20 || mg > 100) errs.push("PCE requiere HDL 20-100 mg/dL");
    }
  }
  if (errs.length) throw new CalcError("Entradas fuera de rango: " + errs.join("; "), { errors: errs });
}

function compute(model, raw) {
  const p = normalizeInputs(raw);
  validate(p, model);
  const def = MODELS[model];
  let risk, category;
  if (model === "score2") {
    risk = E.score2Calc(p);
    category = E.score2Category(p, risk * 100);
  } else if (model === "score2_op") {
    risk = E.score2OpCalc(p);
    category = E.score2Category(p, risk * 100);
  } else if (model === "who_lab") {
    risk = E.whoCalc({ ...p, version: "lab" });
    category = E.whoCategory(risk * 100);
  } else if (model === "who_nonlab") {
    risk = E.whoCalc({ ...p, version: "nonlab" });
    category = E.whoCategory(risk * 100);
  } else if (model === "ascvd") {
    risk = E.pceCalc({ ...p, totalChol: p.totalChol * MGDL_PER_MMOL, hdlChol: p.hdlChol * MGDL_PER_MMOL });
    category = E.pceCategory(risk * 100);
  } else if (model === "frs") {
    risk = E.frsCalc({ ...p, totalChol: p.totalChol * MGDL_PER_MMOL, hdlChol: p.hdlChol * MGDL_PER_MMOL });
    category = E.frsCategory(risk * 100);
  }
  if (!Number.isFinite(risk)) throw new CalcError("El motor no pudo calcular con esas entradas");
  return {
    model: def.code,
    riskPct: Math.round(risk * 10000) / 100,   // 2 decimales
    category,
    engineVersion: ENGINE_VERSION,
    inputs: p,
  };
}

module.exports = { compute, CalcError, ENGINE_VERSION, MODELS, MGDL_PER_MMOL };
