// Pruebas del motor de calculo CardioRisk contra vectores publicados.
// Ejecutar: node test_calc_engine.js  (con who_data.js y calc_engine.js en el mismo dir)
"use strict";

require("../server/engine/who_data.js");
const E = require("../server/engine/calc_engine.js");

let pass = 0, fail = 0;
function approx(name, got, want, tol, unit) {
  const ok = Math.abs(got - want) <= tol;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: got=${got.toFixed(2)}${unit || "%"} want=${want}${unit || "%"} (tol ${tol})`);
  ok ? pass++ : fail++;
}
function check(name, cond) {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}`);
  cond ? pass++ : fail++;
}

// ======================= SCORE2 (paper EHJ 2021, abstract) ==================
// 50y fumador SBP140 CT5.5 HDL1.3 noDM: hombre low 5.9 / very_high 14.0; mujer low 4.2 / very_high 13.7
approx("SCORE2 M low",      E.score2Calc({age:50, sex:"M", smoker:true,  sbp:140, totalChol:5.5, hdlChol:1.3, diabetes:false, region:"low"}) * 100, 5.9, 0.15);
approx("SCORE2 M very_high",E.score2Calc({age:50, sex:"M", smoker:true,  sbp:140, totalChol:5.5, hdlChol:1.3, diabetes:false, region:"very_high"}) * 100, 14.0, 0.15);
approx("SCORE2 F low",      E.score2Calc({age:50, sex:"F", smoker:true,  sbp:140, totalChol:5.5, hdlChol:1.3, diabetes:false, region:"low"}) * 100, 4.2, 0.15);
approx("SCORE2 F very_high",E.score2Calc({age:50, sex:"F", smoker:true,  sbp:140, totalChol:5.5, hdlChol:1.3, diabetes:false, region:"very_high"}) * 100, 13.7, 0.15);

// ======================= SCORE2-OP (PMC8248997) =============================
// Referencia PyCVDRisk validada (hombre 75 noFum SBP150 CT5.5 HDL1.4):
approx("SCORE2-OP M75 low", E.score2OpCalc({age:75, sex:"M", smoker:false, sbp:150, totalChol:5.5, hdlChol:1.4, diabetes:false, region:"low"}) * 100, 14.10, 0.15);
approx("SCORE2-OP F75 low", E.score2OpCalc({age:75, sex:"F", smoker:false, sbp:150, totalChol:5.5, hdlChol:1.4, diabetes:false, region:"low"}) * 100, 10.65, 0.15);

// ======================= PCE (Goff 2013, tests CVrisk) =====================
const pceBase = {age:55, totalChol:213, hdlChol:50, sbp:140, bpTreated:false, smoker:false, diabetes:false};
approx("PCE F white 2.76", E.pceCalc({...pceBase, sex:"F", race:"white"}) * 100, 2.76, 0.05);
approx("PCE M white 7.01", E.pceCalc({...pceBase, sex:"M", race:"white"}) * 100, 7.01, 0.05);
approx("PCE F aa 5.08",    E.pceCalc({...pceBase, sex:"F", race:"aa"}) * 100, 5.08, 0.05);
approx("PCE M aa 7.95",    E.pceCalc({...pceBase, sex:"M", race:"aa"}) * 100, 7.95, 0.05);

// ======================= Framingham 2008 (tests CVrisk) ====================
approx("FRS M 13.53", E.frsCalc({age:55, sex:"M", totalChol:213, hdlChol:50, sbp:140, bpTreated:false, smoker:false, diabetes:false}) * 100, 13.53, 0.05);

// ======================= WHO 2019 (referencia PyCVDRisk validada) ==========
// hombre 60, SBP140, noFum, CT5.5, noDM, 2017
approx("WHO lab PER M",  E.whoCalc({age:60, sex:"M", sbp:140, smoker:false, version:"lab", totalChol:5.5, diabetes:false, country:"PER"}) * 100, 6.07, 0.05);
approx("WHO lab MEX M",  E.whoCalc({age:60, sex:"M", sbp:140, smoker:false, version:"lab", totalChol:5.5, diabetes:false, country:"MEX"}) * 100, 6.54, 0.05);
approx("WHO lab ARG M",  E.whoCalc({age:60, sex:"M", sbp:140, smoker:false, version:"lab", totalChol:5.5, diabetes:false, country:"ARG"}) * 100, 9.28, 0.05);
approx("WHO nonlab BRA F", E.whoCalc({age:60, sex:"F", sbp:140, smoker:false, version:"nonlab", bmi:27, country:"BRA"}) * 100, 4.84, 0.05);

// ======================= Monotonia (riesgo sube con cada factor) ===========
const base = {age:55, sex:"M", smoker:false, sbp:130, totalChol:5.0, hdlChol:1.4, diabetes:false, region:"moderate"};
const r0 = E.score2Calc(base);
check("SCORE2 monotonia edad",   E.score2Calc({...base, age:65}) > r0);
check("SCORE2 monotonia fumador", E.score2Calc({...base, smoker:true}) > r0);
check("SCORE2 monotonia SBP",    E.score2Calc({...base, sbp:160}) > r0);
check("SCORE2 monotonia CT",     E.score2Calc({...base, totalChol:7.0}) > r0);
check("SCORE2 monotonia HDL",    E.score2Calc({...base, hdlChol:1.0}) > r0);
check("SCORE2 monotonia DM",     E.score2Calc({...base, diabetes:true}) > r0);
check("SCORE2 monotonia region", E.score2Calc({...base, region:"very_high"}) > r0 && E.score2Calc({...base, region:"low"}) < r0);
check("PCE monotonia tto",       E.pceCalc({age:55, sex:"F", race:"white", totalChol:213, hdlChol:50, sbp:140, bpTreated:true, smoker:false, diabetes:false}) > E.pceCalc({age:55, sex:"F", race:"white", totalChol:213, hdlChol:50, sbp:140, bpTreated:false, smoker:false, diabetes:false}));
check("WHO monotonia fumador",   E.whoCalc({age:60, sex:"M", sbp:140, smoker:true, version:"lab", totalChol:5.5, diabetes:false, country:"MEX"}) > E.whoCalc({age:60, sex:"M", sbp:140, smoker:false, version:"lab", totalChol:5.5, diabetes:false, country:"MEX"}));
check("FRS monotonia DM",        E.frsCalc({age:55, sex:"M", totalChol:213, hdlChol:50, sbp:140, bpTreated:false, smoker:false, diabetes:true}) > E.frsCalc({age:55, sex:"M", totalChol:213, hdlChol:50, sbp:140, bpTreated:false, smoker:false, diabetes:false}));

// Categorias
check("Cat SCORE2 45y vhigh", E.score2Category({age:45}, 8.0) === "vhigh");
check("Cat SCORE2 60y high", E.score2Category({age:60}, 7.0) === "high");
check("Cat SCORE2 75y lm", E.score2Category({age:75}, 6.0) === "lm");
check("Cat WHO 15% moderate", E.whoCategory(15) === "moderate");
check("Cat PCE 6% borderline", E.pceCategory(6) === "borderline");

// ======================= Resultado ==========================================
console.log(`\n=== ${pass} PASS, ${fail} FAIL ===`);
process.exit(fail ? 1 : 0);
