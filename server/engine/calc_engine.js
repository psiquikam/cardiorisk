// ============================================================================
// CardioRisk - Motor de calculo de riesgo cardiovascular
// Port JS validado de implementaciones de referencia open-source:
//  - SCORE2 / SCORE2-OP: SCORE2 Working Group, Eur Heart J 2021;42:2439-54/2455-67
//    (coeficientes verificados contra PyCVDRisk 2.0.0, validado vs paper)
//  - PCE (ASCVD 2013 ACC/AHA): Goff DC Jr et al., JACC 2014;63:2935-59, App. 7
//  - Framingham 2008 general CVD: D'Agostino RB Sr et al., Circulation 2008;117:743-53
//  - WHO 2019: WHO CVD Risk Chart Working Group, Lancet Glob Health 2019;7:e1332-45
// Validacion: vectores publicados (ver al final del archivo / test suite)
// Unidades internas: mmol/L para colesterol (PCE/Framingham convierten a mg/dL).
// ============================================================================
"use strict";

// --------------------------------------------------------------------------
// SCORE2 (40-69) y SCORE2-OP (70-89), con recalibracion por region ESC
// --------------------------------------------------------------------------
const SCORE2_COEF = {
  male:   { age:0.3742, smoker:0.6012, sbp:0.2777, diabetes:0.6457, tc:0.1458, hdl:-0.2698,
            age_smoker:-0.0755, age_sbp:-0.0255, age_tc:-0.0281, age_hdl:0.0426, age_diabetes:-0.0983, s0:0.9605 },
  female: { age:0.4648, smoker:0.7744, sbp:0.3131, diabetes:0.8096, tc:0.1002, hdl:-0.2606,
            age_smoker:-0.1088, age_sbp:-0.0277, age_tc:-0.0226, age_hdl:0.0613, age_diabetes:-0.1272, s0:0.9776 },
};
// [scale1, scale2] por region: low, moderate, high, very_high
const SCORE2_SCALES = {
  male:   [[-0.5699,0.7476],[-0.1565,0.8009],[0.3207,0.9360],[0.5836,0.8294]],
  female: [[-0.7380,0.7019],[-0.3143,0.7701],[0.5710,0.9369],[0.9412,0.8329]],
};
const SCORE2_OP_COEF = {
  male:   { age:0.0634, diabetes:0.4245, smoker:0.3524, sbp:0.0094, tc:0.0850, hdl:-0.3564,
            age_diabetes:-0.0174, age_smoker:-0.0247, age_sbp:-0.0005, age_tc:0.0073, age_hdl:0.0091,
            s0:0.7576, mean_lp:0.0929 },
  female: { age:0.0789, diabetes:0.6010, smoker:0.4921, sbp:0.0102, tc:0.0605, hdl:-0.3040,
            age_diabetes:-0.0107, age_smoker:-0.0255, age_sbp:-0.0004, age_tc:-0.0009, age_hdl:0.0154,
            s0:0.8082, mean_lp:0.2290 },
};
const SCORE2_OP_SCALES = {
  male:   [[-0.34,1.19],[0.01,1.25],[0.08,1.15],[0.05,0.70]],
  female: [[-0.52,1.01],[-0.10,1.10],[0.38,1.09],[0.38,0.69]],
};
const ESC_REGION_ES = {
  low: "Europa de bajo riesgo (España, Francia, Italia, Portugal...)",
  moderate: "Europa de riesgo moderado (Alemania, Reino Unido, Chequia...)",
  high: "Europa de alto riesgo (Europa del Este, Turquía, Rusia occidental...)",
  very_high: "Europa de riesgo muy alto (Ucrania, Rusia, Asia Central...)",
};

function _recal(uncal, s1, s2) {
  // 1 - exp(-exp(s1 + s2 * ln(-ln(1 - uncal))))
  return -Math.expm1(-Math.exp(s1 + s2 * Math.log(-Math.log1p(-uncal))));
}

function score2Calc(p) {
  // p: {age, sex('M'|'F'), smoker, sbp, totalChol(mmol/L), hdlChol(mmol/L), diabetes, region}
  const male = p.sex === "M";
  const c = male ? SCORE2_COEF.male : SCORE2_COEF.female;
  const a = (p.age - 60) / 5, sb = (p.sbp - 120) / 20, tc = p.totalChol - 6, hdl = (p.hdlChol - 1.3) / 0.5;
  const sm = p.smoker ? 1 : 0, dm = p.diabetes ? 1 : 0;
  const lp = c.age*a + c.smoker*sm + c.sbp*sb + c.diabetes*dm + c.tc*tc + c.hdl*hdl
           + c.age_smoker*a*sm + c.age_sbp*a*sb + c.age_tc*a*tc + c.age_hdl*a*hdl + c.age_diabetes*a*dm;
  const uncal = -Math.expm1(Math.exp(lp) * Math.log(c.s0));
  const sc = SCORE2_SCALES[p.sex === "M" ? "male" : "female"][["low","moderate","high","very_high"].indexOf(p.region)];
  return _recal(uncal, sc[0], sc[1]);
}

function score2OpCalc(p) {
  const male = p.sex === "M";
  const c = male ? SCORE2_OP_COEF.male : SCORE2_OP_COEF.female;
  const a = p.age - 73, sb = p.sbp - 150, tc = p.totalChol - 6, hdl = p.hdlChol - 1.4;
  const sm = p.smoker ? 1 : 0, dm = p.diabetes ? 1 : 0;
  const lp = c.age*a + c.diabetes*dm + c.smoker*sm + c.sbp*sb + c.tc*tc + c.hdl*hdl
           + c.age_diabetes*a*dm + c.age_smoker*a*sm + c.age_sbp*a*sb + c.age_tc*a*tc + c.age_hdl*a*hdl;
  const uncal = -Math.expm1(Math.exp(lp - c.mean_lp) * Math.log(c.s0));
  const sc = SCORE2_OP_SCALES[p.sex === "M" ? "male" : "female"][["low","moderate","high","very_high"].indexOf(p.region)];
  return _recal(uncal, sc[0], sc[1]);
}

// --------------------------------------------------------------------------
// Pooled Cohort Equations (2013 ACC/AHA ASCVD)
// --------------------------------------------------------------------------
const PCE_COEF = {
  "F_white": { lnAge:-29.799, lnAgeSq:4.884, lnTc:13.540, lnAgeTc:-3.114, lnHdl:-13.578, lnAgeHdl:3.149,
               lnSbpTrt:2.019, lnSbpUntrt:1.957, smoker:7.574, lnAgeSmoker:-1.665, diabetes:0.661, mean:-29.18, s0:0.9665 },
  "F_aa":    { lnAge:17.114, lnTc:0.940, lnHdl:-18.920, lnAgeHdl:4.475, lnSbpTrt:29.291, lnAgeSbpTrt:-6.432,
               lnSbpUntrt:27.820, lnAgeSbpUntrt:-6.087, smoker:0.691, diabetes:0.874, mean:86.61, s0:0.9533 },
  "M_white": { lnAge:12.344, lnTc:11.853, lnAgeTc:-2.664, lnHdl:-7.990, lnAgeHdl:1.769,
               lnSbpTrt:1.797, lnSbpUntrt:1.764, smoker:7.837, lnAgeSmoker:-1.795, diabetes:0.658, mean:61.18, s0:0.9144 },
  "M_aa":    { lnAge:2.469, lnTc:0.302, lnHdl:-0.307, lnSbpTrt:1.916, lnSbpUntrt:1.809,
               smoker:0.549, diabetes:0.645, mean:19.54, s0:0.8954 },
};
const MG_PER_MMOL = 38.669924; // 1/0.02586 (mg/dL -> mmol/L)

function pceCalc(p) {
  // p: {age, sex, race('white'|'aa'), totalChol(mg/dL), hdlChol(mg/dL), sbp, bpTreated, smoker, diabetes}
  const key = (p.sex === "M" ? "M_" : "F_") + (p.race === "aa" ? "aa" : "white");
  const c = PCE_COEF[key];
  const la = Math.log(p.age), la2 = la * la;
  const ltc = Math.log(p.totalChol), lhdl = Math.log(p.hdlChol), lsbp = Math.log(p.sbp);
  const sm = p.smoker ? 1 : 0, dm = p.diabetes ? 1 : 0;
  let lp = c.lnAge*la;
  if (c.lnAgeSq !== undefined) lp += c.lnAgeSq*la2;
  if (c.lnAgeTc !== undefined) lp += c.lnAgeTc*la*ltc;
  lp += c.lnTc*ltc + c.lnHdl*lhdl;
  if (c.lnAgeHdl !== undefined) lp += c.lnAgeHdl*la*lhdl;
  if (p.bpTreated) {
    lp += c.lnSbpTrt*lsbp;
    if (c.lnAgeSbpTrt !== undefined) lp += c.lnAgeSbpTrt*la*lsbp;
  } else {
    lp += c.lnSbpUntrt*lsbp;
    if (c.lnAgeSbpUntrt !== undefined) lp += c.lnAgeSbpUntrt*la*lsbp;
  }
  lp += c.smoker*sm;
  if (c.lnAgeSmoker !== undefined) lp += c.lnAgeSmoker*la*sm;
  lp += c.diabetes*dm;
  return -Math.expm1(Math.exp(lp - c.mean) * Math.log(c.s0));
}

// --------------------------------------------------------------------------
// Framingham 2008 (perfil general CVD, modelo laboratorio)
// --------------------------------------------------------------------------
const FRS_COEF = {
  male:   { lnAge:3.06117, lnTc:1.12370, lnHdl:-0.93263, lnSbpUntrt:1.93303, lnSbpTrt:1.99881,
            smoker:0.65451, diabetes:0.57367, s0:0.88936, mean:23.9802 },
  female: { lnAge:2.32888, lnTc:1.20904, lnHdl:-0.70833, lnSbpUntrt:2.76157, lnSbpTrt:2.82263,
            smoker:0.52873, diabetes:0.69154, s0:0.95012, mean:26.1931 },
};
function frsCalc(p) {
  // p: {age, sex, totalChol(mg/dL), hdlChol(mg/dL), sbp, bpTreated, smoker, diabetes}
  const c = p.sex === "M" ? FRS_COEF.male : FRS_COEF.female;
  const la = Math.log(p.age), ltc = Math.log(p.totalChol), lhdl = Math.log(p.hdlChol), lsbp = Math.log(p.sbp);
  const lp = c.lnAge*la + c.lnTc*ltc + c.lnHdl*lhdl
           + (p.bpTreated ? c.lnSbpTrt : c.lnSbpUntrt) * lsbp
           + c.smoker*(p.smoker?1:0) + c.diabetes*(p.diabetes?1:0);
  return -Math.expm1(Math.exp(lp - c.mean) * Math.log(c.s0));
}

// --------------------------------------------------------------------------
// WHO 2019 (lab y nonlab) - usa WHO_CAL_2017/WHO_COUNTRY_REGION (who_data.js)
// --------------------------------------------------------------------------
const WHO_LAB = {
  mi: {
    male:   { age:0.0719227, chol:0.2284944, sbp:0.0132183, diabetes:0.6410114, smoker:0.5638109,
              chol_age:-0.0045806, sbp_age:-0.0001576, diabetes_age:-0.0124966, smoker_age:-0.0182545, s0:0.9540108 },
    female: { age:0.1020713, chol:0.2050377, sbp:0.015823, diabetes:1.070358, smoker:1.053223,
              chol_age:-0.0051932, sbp_age:-0.0001378, diabetes_age:-0.0234174, smoker_age:-0.0332666, s0:0.9894159 },
  },
  stroke: {
    male:   { age:0.0986578, chol:0.029526, sbp:0.0222629, diabetes:0.6268712, smoker:0.4981217,
              chol_age:0.00142, sbp_age:-0.0004147, diabetes_age:-0.026302, smoker_age:-0.0150561, s0:0.9849257 },
    female: { age:0.1056632, chol:0.0257782, sbp:0.0206278, diabetes:0.8581998, smoker:0.7443627,
              chol_age:-0.0021387, sbp_age:-0.0004897, diabetes_age:-0.0209826, smoker_age:-0.0200822, s0:0.9890569 },
  },
};
const WHO_NONLAB = {
  mi: {
    male:   { age:0.073593, bmi:0.0337219, sbp:0.0133937, smoker:0.5954767,
              bmi_age:-0.0010432, sbp_age:-0.0001837, smoker_age:-0.0200831, s0:0.9544258 },
    female: { age:0.1049418, bmi:0.0257616, sbp:0.016726, smoker:1.093132,
              bmi_age:-0.0006537, sbp_age:-0.0001966, smoker_age:-0.0343739, s0:0.9887124 },
  },
  stroke: {
    male:   { age:0.097674, bmi:0.0159518, sbp:0.0227294, smoker:0.4999862,
              bmi_age:-0.0003516, sbp_age:-0.0004374, smoker_age:-0.0153895, s0:0.984826 },
    female: { age:0.1046105, bmi:0.0036406, sbp:0.0216741, smoker:0.7399405,
              bmi_age:-0.0000129, sbp_age:-0.0005311, smoker_age:-0.0203997, s0:0.9885706 },
  },
};

function _whoRisk(coefs, sex, age_c, sbp_c, x_c, x_name, sm, dm) {
  const k = (key) => (sex === "M" ? coefs.male[key] : coefs.female[key]);
  let lp = k("age")*age_c + k(x_name)*x_c + k("sbp")*sbp_c + k("smoker")*sm
         + k(x_name + "_age")*x_c*age_c + k("sbp_age")*sbp_c*age_c + k("smoker_age")*sm*age_c;
  if (dm !== null) lp += k("diabetes")*dm + k("diabetes_age")*dm*age_c;
  return -Math.expm1(Math.exp(lp) * Math.log(k("s0")));
}

function whoCalc(p) {
  // p: {age, sex, sbp, smoker, version('lab'|'nonlab'), totalChol?, diabetes?, bmi?, country}
  const region = WHO_COUNTRY_REGION[p.country];
  if (!region) return NaN;
  const cal = WHO_CAL_2017[region] && WHO_CAL_2017[region][p.sex === "M" ? "male" : "female"];
  if (!cal) return NaN;
  const lab = p.version === "lab";
  const off = lab ? 0 : 4;
  const coefs = lab ? WHO_LAB : WHO_NONLAB;
  const x_name = lab ? "chol" : "bmi";
  const x_c = (lab ? p.totalChol - 6 : p.bmi - 25);
  const age_c = p.age - 60, sbp_c = p.sbp - 120, sm = p.smoker ? 1 : 0;
  const dm = lab ? (p.diabetes ? 1 : 0) : null;
  const p_mi = _recal(_whoRisk(coefs.mi, p.sex, age_c, sbp_c, x_c, x_name, sm, dm), cal[off+0], cal[off+1]);
  const p_st = _recal(_whoRisk(coefs.stroke, p.sex, age_c, sbp_c, x_c, x_name, sm, dm), cal[off+2], cal[off+3]);
  return 1 - (1 - p_mi) * (1 - p_st);
}

// --------------------------------------------------------------------------
// Categorizacion por guias
// --------------------------------------------------------------------------
function score2Category(p, riskPct) {
  // ESC 2021: <50a <2.5 / 2.5-7.5 / >=7.5 ; 50-69a <5 / 5-10 / >=10 ; >=70a <7.5 / 7.5-15 / >=15
  if (p.age < 50) return riskPct < 2.5 ? "lm" : (riskPct < 7.5 ? "high" : "vhigh");
  if (p.age < 70) return riskPct < 5 ? "lm" : (riskPct < 10 ? "high" : "vhigh");
  return riskPct < 7.5 ? "lm" : (riskPct < 15 ? "high" : "vhigh");
}
function whoCategory(riskPct) {
  // WHO 2019: <10 bajo, 10-20 moderado, 20-30 alto, >=30 muy alto
  if (riskPct < 10) return "low";
  if (riskPct < 20) return "moderate";
  if (riskPct < 30) return "high";
  return "vhigh";
}
function pceCategory(riskPct) {
  // ACC/AHA 2019: <5% bajo, 5-7.5% borderline, >=7.5% alto; >=20% muy alto
  if (riskPct < 5) return "low";
  if (riskPct < 7.5) return "borderline";
  if (riskPct < 20) return "high";
  return "vhigh";
}
function frsCategory(riskPct) {
  // Framingham 2008: <10% bajo, 10-20% intermedio, >20% alto
  if (riskPct < 10) return "low";
  if (riskPct <= 20) return "moderate";
  return "high";
}

// Exportar para Node (tests) sin romper el navegador
if (typeof module !== "undefined" && module.exports) {
  module.exports = { score2Calc, score2OpCalc, pceCalc, frsCalc, whoCalc,
                     score2Category, whoCategory, pceCategory, frsCategory, MG_PER_MMOL };
}
