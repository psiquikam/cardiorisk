// ============================================================================
// CardioRisk - Motor de alertas (reglas derivadas de guias, server-side)
// Umbrales citados: ESC 2024 HTA; ESC/EAS lipidos; ADA diabetes.
// Nunca prescriptivo: cada alerta formula una accion a consultar con salud.
// ============================================================================
"use strict";

const MS_DAY = 86400000;
const daysSince = (d) => Math.floor((Date.now() - new Date(d + "T00:00:00Z").getTime()) / MS_DAY);

function lastBy(list, key) {
  const withKey = list.filter((m) => m[key] != null);
  return withKey.length ? withKey[0] : null; // lista ordenada DESC por fecha
}

/**
 * @param {object} profile - perfil clinico (puede ser null)
 * @param {Array} measurements - mediciones ordenadas DESC por takenOn
 * @param {Array} assessments - calculos ordenados DESC por createdAt
 * @returns {Array<{level,code,text,source}>}
 */
function buildAlerts(profile, measurements, assessments) {
  const A = [];
  const p = profile || {};
  const isDM = (p.conditions || []).includes("dm2");
  const isHTN = (p.conditions || []).includes("htn");
  const secondary = p.prevention === "secondary";
  const cfg = p.alerts || { bp: true, lip: true, a1c: false, w: true };

  // ---- Presion arterial ----
  const bp = lastBy(measurements, "sbp");
  if (bp) {
    if (bp.sbp >= 180 || (bp.dbp != null && bp.dbp >= 110)) {
      A.push({ level: "danger", code: "BP_CRISIS",
        text: `Presion ${bp.sbp}${bp.dbp != null ? "/" + bp.dbp : ""} mmHg: rango de crisis hipertensiva. Contacta tu servicio de salud hoy mismo.`,
        source: "ESC 2024: PA >=180/110 requiere evaluacion medica sin demora" });
    } else if (bp.sbp >= 140) {
      A.push({ level: "warn", code: "BP_HIGH",
        text: `Tu ultima PAS fue ${bp.sbp} mmHg (rango de hipertension en consulta). Con 2-3 mediciones domiciliarias promediadas (>=135/85), comentalo con tu medico.`,
        source: "ESC 2024: hipertension >=140/90 consulta; >=135/85 domicilio" });
    } else if (bp.sbp >= 120) {
      A.push({ level: "info", code: "BP_ELEVATED",
        text: `Tu ultima PAS fue ${bp.sbp} mmHg (presion elevada sin hipertension). Refuerza estilo de vida y controla anualmente.`,
        source: "ESC 2024: PA elevada 120-139/70-89" });
    }
    const d = daysSince(bp.takenOn);
    if (cfg.bp && d > (isHTN ? 30 : 90)) {
      A.push({ level: "info", code: "BP_STALE",
        text: `Hace ${d} dias que no registras presion arterial. ${isHTN ? "Con hipertension, un control mensual ayuda a ver tendencias." : "Un control trimestral es razonable si no tienes hipertension."}`,
        source: "Frecuencia sugerida por la app segun tu perfil" });
    }
  } else {
    A.push({ level: "info", code: "BP_NONE",
      text: "Registra tu presion arterial en la Bitacora para activar el seguimiento.",
      source: "" });
  }

  // ---- LDL ----
  const ldl = lastBy(measurements, "ldlMgdl");
  if (ldl) {
    const goal = secondary ? 55 : (isDM || (p.conditions || []).includes("ckd")) ? 70 : 100;
    if (ldl.ldlMgdl > goal) {
      A.push({ level: "warn", code: "LDL_ABOVE_GOAL",
        text: `Tu LDL (${ldl.ldlMgdl} mg/dL) esta por encima de la meta sugerida para tu perfil (<${goal} mg/dL). Comenta con tu medico si conviene intensificar dieta o tratamiento.`,
        source: "ESC/EAS: metas de LDL por categoria de riesgo" });
    }
    const d = daysSince(ldl.takenOn);
    if (cfg.lip && d > 365) {
      A.push({ level: "info", code: "LIP_STALE",
        text: `Tu ultimo perfil lipidico tiene ${d} dias. Se sugiere repetirlo cada 6-12 meses con factores de riesgo.`,
        source: "ESC/EAS 2021" });
    }
  }

  // ---- HbA1c (solo diabetes) ----
  const a1c = lastBy(measurements, "hba1cPct");
  if (a1c && isDM) {
    if (a1c.hba1cPct > 8) {
      A.push({ level: "warn", code: "A1C_HIGH",
        text: `HbA1c ${a1c.hba1cPct}%: por encima de la meta general (<7% en muchos adultos; tu medico la individualiza).`,
        source: "ADA Standards of Care 2025" });
    }
    const d = daysSince(a1c.takenOn);
    if (cfg.a1c && d > 183) {
      A.push({ level: "info", code: "A1C_STALE",
        text: `Ultima HbA1c hace ${d} dias. Con diabetes se controla cada 3-6 meses.`,
        source: "ADA 2025" });
    }
  }

  // ---- Peso ----
  const w = lastBy(measurements, "weightKg");
  if (w && cfg.w) {
    const d = daysSince(w.takenOn);
    if (d > 14) {
      A.push({ level: "info", code: "W_STALE",
        text: `Hace ${d} dias que no registras peso. Un pesaje semanal muestra tendencias antes de que se noten.`,
        source: "" });
    }
  }

  // ---- Calculo de riesgo vencido ----
  const lastCalc = assessments && assessments.length ? assessments[0] : null;
  const calcDate = lastCalc ? (lastCalc.createdAt || lastCalc.created_at) : null;
  if (!lastCalc) {
    A.push({ level: "info", code: "RISK_NONE",
      text: "Calcula tu riesgo cardiovascular en la pestaña Calculadora (prevencion primaria, sin ECV previa).",
      source: "" });
  } else if (calcDate && daysSince(new Date(calcDate).toISOString().slice(0, 10)) > 180) {
    A.push({ level: "info", code: "RISK_STALE",
      text: "Tu ultimo calculo de riesgo tiene mas de 6 meses. Recalcular tras cambios de habitos o valores renueva la estimacion.",
      source: "" });
  }

  // ---- Prevencion secundaria ----
  if (secondary) {
    A.push({ level: "danger", code: "SECONDARY_GOALS",
      text: "Prevencion secundaria: tus metas son mas estrictas (LDL <55 mg/dL, PA <130/80 si la toleras) y los controles mas frecuentes. Asegura seguimiento medico regular.",
      source: "ESC 2021 prevencion / ESC 2024 HTA" });
    A.push({ level: "info", code: "REHAB",
      text: "Si tuviste un evento y no haces rehabilitacion cardiaca, preguntala: reduce mortalidad y reingresos.",
      source: "ESC 2021" });
  }

  return A;
}

module.exports = { buildAlerts };
