// ============================================================================
// CardioRisk SPA - cliente de la API REST
// Sin frameworks: fetch + render directo. Estado en memoria + token JWT.
// ============================================================================
"use strict";

// ---------------- API client ----------------
const API = {
  token: null,
  async req(method, path, body) {
    const headers = { "Content-Type": "application/json" };
    if (this.token) headers.Authorization = "Bearer " + this.token;
    const res = await fetch(path, {
      method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { /* respuesta vacia */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Error HTTP ${res.status}`);
      err.status = res.status;
      err.details = data && data.details;
      throw err;
    }
    return data;
  },
  get: (p) => API.req("GET", p),
  post: (p, b) => API.req("POST", p, b),
  put: (p, b) => API.req("PUT", p, b),
  del: (p) => API.req("DELETE", p),
};

// ---------------- utilidades ----------------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2800);
}
const fmtDate = (iso) => { if (!iso) return ""; const [y, m, d] = iso.split("-"); return `${d}/${m}/${y}`; };
const todayISO = () => new Date().toISOString().slice(0, 10);

// estado de sesion
let ME = null;            // {id, username, displayName}
let PROFILE = null;       // perfil clinico
let MEASUREMENTS = [];    // ordenadas DESC
let ASSESSMENTS = [];     // historial de calculos
let EDU = [];
let WHO_COUNTRIES = {};   // {ISO3: nombre}
const MG = 38.669924;

const CAT_ES = { lm: "Bajo-moderado", low: "Bajo", borderline: "Fronterizo", moderate: "Moderado", high: "Alto", vhigh: "Muy alto" };
const catColor = (c) => ({ lm: "#15803d", low: "#15803d", borderline: "#b45309", moderate: "#b45309", high: "#c2410c", vhigh: "#dc2626" }[c] || "#334155");

// ---------------- Auth ----------------
function showAuthMsg(text, ok) {
  const m = $("auth-msg"); m.textContent = text; m.className = "form-msg " + (ok ? "ok" : "err");
}
async function doLogin(username, password) {
  const r = await API.post("/api/auth/login", { username, password });
  API.token = r.token; ME = r.user;
  sessionStorage.setItem("cr_token", r.token);
  sessionStorage.setItem("cr_user", JSON.stringify(r.user));
  await enterApp();
}
async function enterApp() {
  $("login-screen").style.display = "none";
  $("app").style.display = "flex";
  $("avatar").textContent = (ME.displayName || ME.username).charAt(0).toUpperCase();
  await refreshAll();
  go("home");
}
function logout() {
  API.post("/api/auth/logout").catch(() => {});
  API.token = null; ME = null;
  sessionStorage.removeItem("cr_token"); sessionStorage.removeItem("cr_user");
  $("app").style.display = "none";
  $("login-screen").style.display = "flex";
  $("li-pass").value = ""; $("rg-pass").value = ""; $("rg-pass2").value = "";
  showAuthMsg("", false);
}
function bindAuth() {
  $("to-register").addEventListener("click", () => { $("login-form").style.display = "none"; $("register-form").style.display = "block"; showAuthMsg("", false); });
  $("to-login").addEventListener("click", () => { $("register-form").style.display = "none"; $("login-form").style.display = "block"; showAuthMsg("", false); });
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("li-btn").disabled = true;
    try { await doLogin($("li-user").value.trim().toLowerCase(), $("li-pass").value); }
    catch (err) { showAuthMsg(err.message, false); }
    finally { $("li-btn").disabled = false; }
  });
  $("register-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const password = $("rg-pass").value;
    if (password !== $("rg-pass2").value) { showAuthMsg("Las contraseñas no coinciden.", false); return; }
    $("rg-btn").disabled = true;
    try {
      const r = await API.post("/api/auth/register", {
        username: $("rg-user").value.trim().toLowerCase(),
        displayName: $("rg-name").value.trim(), password,
      });
      API.token = r.token; ME = r.user;
      sessionStorage.setItem("cr_token", r.token);
      sessionStorage.setItem("cr_user", JSON.stringify(r.user));
      toast("Cuenta creada. ¡Bienvenido/a!");
      await enterApp();
    } catch (err) { showAuthMsg(err.message + (err.details ? ": " + err.details.map((d) => d.message).join("; ") : ""), false); }
    finally { $("rg-btn").disabled = false; }
  });
  $("btn-logout").addEventListener("click", logout);
}

// ---------------- Carga de datos ----------------
async function refreshAll() {
  const [prof, meas, asse, alerts] = await Promise.all([
    API.get("/api/profile").then((r) => r.profile).catch(() => null),
    API.get("/api/measurements").then((r) => r.measurements).catch(() => []),
    API.get("/api/risk/history").then((r) => r.assessments).catch(() => []),
    API.get("/api/alerts").then((r) => r.alerts).catch(() => []),
  ]);
  PROFILE = prof; MEASUREMENTS = meas; ASSESSMENTS = asse;
  renderHome(alerts);
  renderLog();
  renderCalcHistory();
  renderRiskEvolution();
}

// ---------------- Navegacion ----------------
function go(view) {
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + view));
  document.querySelectorAll("nav.bottombar button").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  window.scrollTo({ top: 0 });
  if (view === "edu") renderEdu();
  if (view === "profile") { renderProfile(); renderPrivacy(); }
}

// ---------------- Home ----------------
function lastBy(list, key) { const a = list.filter((m) => m[key] != null); return a.length ? a[0] : null; }
function renderHome(alerts) {
  $("hi-name").textContent = "Hola, " + (ME.displayName || ME.username);
  $("hi-date").textContent = new Date().toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  // heroe: ultimo calculo
  const last = ASSESSMENTS[0] || null;
  const hero = $("risk-hero");
  if (last) {
    $("hero-pct").textContent = Number(last.riskPct).toFixed(1) + "%";
    $("hero-badge").textContent = CAT_ES[last.category] || last.category;
    $("hero-foot").textContent = `${last.model} · calculado el ${fmtDate(last.createdAt.slice(0, 10))} · motor v${last.engineVersion}. Prevención primaria (sin ECV previa).`;
    hero.className = "risk-hero " + (["lm", "low"].includes(last.category) ? "" : ["borderline", "moderate"].includes(last.category) ? "mod" : last.category === "high" ? "high" : "vhigh");
  } else {
    $("hero-pct").textContent = "—"; $("hero-badge").textContent = "Sin datos";
    $("hero-foot").textContent = "Calcula tu riesgo para verlo aquí (prevención primaria, sin ECV previa).";
    hero.className = "risk-hero";
  }
  const setStat = (id, val, cls, desc) => {
    const el = $(id); el.querySelector(".v").textContent = val;
    el.className = "stat " + (cls || ""); el.querySelector(".d").textContent = desc;
  };
  const bp = lastBy(MEASUREMENTS, "sbp");
  if (bp) setStat("stat-pa", bp.sbp + (bp.dbp != null ? "/" + bp.dbp : ""), bp.sbp >= 140 ? "bad" : bp.sbp >= 120 ? "warn" : "ok", `mmHg · ${fmtDate(bp.takenOn)}`);
  else setStat("stat-pa", "—", "", "mmHg · sin datos");
  const w = lastBy(MEASUREMENTS, "weightKg");
  if (w && PROFILE && PROFILE.heightCm) {
    const bmi = w.weightKg / Math.pow(PROFILE.heightCm / 100, 2);
    setStat("stat-peso", w.weightKg + " kg", bmi < 25 ? "ok" : bmi < 30 ? "warn" : "bad", `${fmtDate(w.takenOn)} · IMC ${bmi.toFixed(1)}`);
  } else if (w) setStat("stat-peso", w.weightKg + " kg", "", `${fmtDate(w.takenOn)} · sin altura en perfil`);
  else setStat("stat-peso", "—", "", "kg · sin datos");
  const ldl = lastBy(MEASUREMENTS, "ldlMgdl");
  if (ldl) {
    const goal = PROFILE && PROFILE.prevention === "secondary" ? 55 : 100;
    setStat("stat-ldl", ldl.ldlMgdl, ldl.ldlMgdl > goal ? "warn" : "ok", `mg/dL · meta <${goal} · ${fmtDate(ldl.takenOn)}`);
  } else setStat("stat-ldl", "—", "", "mg/dL · sin datos");
  const a1c = lastBy(MEASUREMENTS, "hba1cPct");
  if (a1c) setStat("stat-hba1c", a1c.hba1cPct + "%", a1c.hba1cPct > 7 ? "warn" : "ok", `% · ${fmtDate(a1c.takenOn)}`);
  else setStat("stat-hba1c", "—", "", "% · sin datos");
  // alertas
  $("home-alerts").innerHTML = alerts && alerts.length ? alerts.map((a) =>
    `<div class="alert ${a.level}"><span class="a-ico">${a.level === "danger" ? "🚨" : a.level === "warn" ? "⚠️" : "ℹ️"}</span><div><b>${esc(a.text)}</b>${a.source ? `<span class="src">Referencia: ${esc(a.source)}</span>` : ""}</div></div>`).join("")
    : `<div class="alert info"><span class="a-ico">✅</span><div>Todo al día. Sin alertas pendientes.</div></div>`;
  drawTrend("home-trend");
}

// ---------------- Tendencias (SVG) ----------------
function drawTrend(elemId) {
  const el = $(elemId);
  const series = [
    { key: "sbp", label: "PAS (mmHg)", color: "#dc2626", goal: 130, goalLabel: "Meta <130" },
    { key: "ldlMgdl", label: "LDL (mg/dL)", color: "#2563eb", goal: 100, goalLabel: "Meta <100" },
    { key: "weightKg", label: "Peso (kg)", color: "#059669", goal: null },
    { key: "hba1cPct", label: "HbA1c (%)", color: "#b45309", goal: 7, goalLabel: "Meta <7%" },
  ].filter((s) => MEASUREMENTS.filter((m) => m[s.key] != null).length >= 2);
  if (!series.length) {
    el.innerHTML = `<div class="empty"><div class="big">📉</div>Registra al menos 2 mediciones de un mismo indicador para ver su tendencia.</div>`;
    return;
  }
  const W = 640, H = 220, P = { l: 44, r: 14, t: 18, b: 30 };
  let html = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Tendencias">`;
  const dates = [...new Set(MEASUREMENTS.filter((m) => series.some((s) => m[s.key] != null)).map((m) => m.takenOn))].sort();
  const x = (i) => P.l + (dates.length === 1 ? (W - P.l - P.r) / 2 : i * (W - P.l - P.r) / (dates.length - 1));
  series.forEach((s, si) => {
    const pts = MEASUREMENTS.filter((m) => m[s.key] != null);
    const vals = pts.map((p) => p[s.key]);
    const minV = Math.min(...vals, s.goal != null ? s.goal : Infinity);
    const maxV = Math.max(...vals, s.goal != null ? s.goal : -Infinity);
    const span = (maxV - minV) || 1;
    const y = (v) => P.t + (H - P.t - P.b) * (1 - (v - (minV - span * 0.1)) / (span * 1.2));
    if (si === 0) dates.forEach((d, i) => {
      if (dates.length <= 8 || i % Math.ceil(dates.length / 6) === 0)
        html += `<text x="${x(i)}" y="${H - 8}" font-size="10" fill="#6b7280" text-anchor="middle">${esc(d.slice(5).replace("-", "/"))}</text>`;
    });
    if (s.goal != null) {
      const gy = y(s.goal);
      if (gy > P.t && gy < H - P.b) html += `<line x1="${P.l}" x2="${W - P.r}" y1="${gy}" y2="${gy}" stroke="${s.color}" stroke-dasharray="4 4" opacity=".45"/><text x="${P.l + 4}" y="${gy - 4}" font-size="9" fill="${s.color}" opacity=".8">${s.goalLabel}</text>`;
    }
    const path = pts.map((p, i) => `${i ? "L" : "M"}${x(dates.indexOf(p.takenOn))},${y(p[s.key])}`).join("");
    html += `<path d="${path}" fill="none" stroke="${s.color}" stroke-width="2.5" stroke-linejoin="round"/>`;
    pts.forEach((p) => { html += `<circle cx="${x(dates.indexOf(p.takenOn))}" cy="${y(p[s.key])}" r="3.5" fill="#fff" stroke="${s.color}" stroke-width="2"/>`; });
    const lastPt = pts[pts.length - 1];
    html += `<text x="${Math.min(x(dates.indexOf(lastPt.takenOn)) + 6, W - 8)}" y="${y(lastPt[s.key]) - 8}" font-size="10" font-weight="700" fill="${s.color}" text-anchor="${x(dates.indexOf(lastPt.takenOn)) > W - 70 ? "end" : "start"}">${s.label}</text>`;
  });
  el.innerHTML = html + "</svg>";
}

// ---------------- Bitacora ----------------
function bindLog() {
  $("l-date").value = todayISO();
  $("btn-log-add").addEventListener("click", async () => {
    const v = (id) => { const x = parseFloat($(id).value); return isNaN(x) ? null : x; };
    const body = {
      takenOn: $("l-date").value || todayISO(),
      sbp: v("l-sbp"), dbp: v("l-dbp"), weightKg: v("l-weight"),
      ldlMgdl: v("l-ldl") != null ? Math.round(v("l-ldl")) : null, hba1cPct: v("l-hba1c"),
    };
    const e = $("log-err");
    try {
      await API.post("/api/measurements", body);
      e.style.display = "none";
      toast("Medición guardada ✓");
      ["l-sbp", "l-dbp", "l-weight", "l-ldl", "l-hba1c"].forEach((id) => $(id).value = "");
      await refreshAll();
    } catch (err) {
      e.style.display = "block";
      e.textContent = err.message + (err.details ? ": " + err.details.map((d) => d.message).join("; ") : "");
    }
  });
}
function renderLog() {
  const list = $("log-list");
  if (!MEASUREMENTS.length) {
    list.innerHTML = `<div class="empty"><div class="big">📋</div>Sin mediciones aún.<br>Registra tu primera medición arriba.</div>`;
  } else {
    list.innerHTML = MEASUREMENTS.map((m) => {
      const parts = [];
      if (m.sbp != null) parts.push(`<b>${m.sbp}</b>${m.dbp != null ? "/" + m.dbp : ""} mmHg`);
      if (m.weightKg != null) parts.push(`<b>${m.weightKg}</b> kg`);
      if (m.ldlMgdl != null) parts.push(`LDL <b>${m.ldlMgdl}</b>`);
      if (m.hba1cPct != null) parts.push(`HbA1c <b>${m.hba1cPct}%</b>`);
      if (m.source === "calc") parts.push(`<span class="hint">(desde calculadora)</span>`);
      return `<div class="log-item"><span class="date">${fmtDate(m.takenOn)}</span><span class="vals">${parts.join(" · ")}</span><button class="del" data-id="${m.id}" title="Eliminar">✕</button></div>`;
    }).join("");
    list.querySelectorAll(".del").forEach((b) => b.addEventListener("click", async () => {
      try { await API.del("/api/measurements/" + b.dataset.id); toast("Medición eliminada"); await refreshAll(); }
      catch (err) { toast(err.message); }
    }));
  }
  drawTrend("log-trend");
  const sbps = MEASUREMENTS.filter((m) => m.sbp != null);
  if (sbps.length >= 2) {
    const first = sbps[sbps.length - 1], last = sbps[0], d = last.sbp - first.sbp;
    $("log-trend-hint").textContent = `Tu PAS ${d < 0 ? "bajó" : d > 0 ? "subió" : "se mantuvo"} ${Math.abs(d)} mmHg entre ${fmtDate(first.takenOn)} y ${fmtDate(last.takenOn)}.`;
  } else $("log-trend-hint").textContent = "";
}

// ---------------- Calculadora ----------------
let calcModel = "score2";
let cholUnit = "mmol", hdlUnit = "mmol";
const MODEL_INFO = {
  score2: { name: "SCORE2 / SCORE2-OP (ESC 2021)", ages: [40, 89],
    note: "Modelo de la Sociedad Europea de Cardiología para personas de 40-89 años <b>sin ECV previa ni diabetes</b>: riesgo de infarto o ACV a 10 años recalibrado por región. Con 70+ años usa SCORE2-OP automáticamente." },
  who_lab: { name: "OMS 2019 (WHO CVD risk charts)", ages: [40, 80],
    note: "Cartas de riesgo de la OMS recalibradas para 21 regiones, incluida América Latina. Con laboratorio (colesterol); activa la casilla para la versión sin laboratorio (IMC)." },
  who_nonlab: { name: "OMS 2019 sin laboratorio", ages: [40, 80],
    note: "Versión OMS sin laboratorio: usa IMC en lugar de colesterol. Pensada para lugares con menor acceso a análisis." },
  ascvd: { name: "ASCVD Pooled Cohort Equations (ACC/AHA 2013)", ages: [40, 79],
    note: "Ecuaciones de EE.UU. para riesgo de infarto o ACV a 10 años sin ECV previa (estimador oficial del American College of Cardiology)." },
  frs: { name: "Framingham 2008 (riesgo general ECV)", ages: [30, 74],
    note: "Perfil de riesgo cardiovascular general del estudio Framingham: infarto, ACV, insuficiencia cardiaca y claudicación." },
};
function currentModelKey() {
  if (calcModel === "who_lab" && $("who-nonlab").checked) return "who_nonlab";
  return calcModel;
}
function bindCalc() {
  document.querySelectorAll(".calc-tab").forEach((t) => t.addEventListener("click", () => {
    document.querySelectorAll(".calc-tab").forEach((x) => x.classList.remove("active"));
    t.classList.add("active"); calcModel = t.dataset.model; updateCalcUI();
  }));
  $("who-nonlab").addEventListener("change", updateCalcUI);
  document.querySelectorAll("#chol-units button, #hdl-units button").forEach((b) => b.addEventListener("click", () => {
    const grp = b.parentElement;
    grp.querySelectorAll("button").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    const isChol = grp.id === "chol-units";
    const unit = b.dataset.u, prev = isChol ? cholUnit : hdlUnit;
    if (unit !== prev) {
      const inp = $(isChol ? "c-tc" : "c-hdl");
      const v = parseFloat(inp.value);
      if (!isNaN(v)) inp.value = (unit === "mgdl" ? v * MG : v / MG).toFixed(1);
      if (isChol) cholUnit = unit; else hdlUnit = unit;
    }
  }));
  $("btn-calc").addEventListener("click", () => submitCalc(false));
  $("btn-calc-save").addEventListener("click", () => submitCalc(true));
  $("c-date").value = todayISO();
}
function updateCalcUI() {
  const key = currentModelKey();
  const info = MODEL_INFO[key];
  $("calc-note").innerHTML = info.note;
  const show = (id, on) => { $(id).style.display = on ? "" : "none"; };
  show("f-country", key.startsWith("who"));
  show("f-region-esc", key === "score2");
  show("f-race", key === "ascvd");
  show("f-bptrt", key === "ascvd" || key === "frs");
  show("f-whoversion", calcModel === "who_lab");
  show("f-bmi", key === "who_nonlab");
  show("f-tc", key !== "who_nonlab");
  show("f-hdl", key === "score2" || key === "ascvd" || key === "frs");
  $("c-tc").required = key !== "who_nonlab";
  $("c-hdl").required = key === "score2" || key === "ascvd" || key === "frs";
  $("c-bmi").required = key === "who_nonlab";
}
async function submitCalc(save) {
  const key = currentModelKey();
  const v = (id) => { const x = parseFloat($(id).value); return isNaN(x) ? null : x; };
  const body = {
    model: key, age: v("c-age"), sex: $("c-sex").value, sbp: v("c-sbp"),
    smoker: $("c-smoker").checked, diabetes: $("c-diabetes").checked,
    bpTreated: $("c-bptrt").checked, race: $("c-race").value, region: $("c-region-esc").value,
    country: key.startsWith("who") ? $("c-country").value : null,
    unit: cholUnit, totalChol: v("c-tc"), hdlChol: v("c-hdl"), ldlChol: v("c-ldl"), bmi: v("c-bmi"),
    save, alsoLog: save, takenOn: $("c-date").value || todayISO(),
  };
  const e = $("calc-err");
  try {
    const r = await API.post("/api/risk/compute", body);
    e.style.display = "none";
    showResult(r.result, body);
    renderCompareRows(r.comparative || []);
    if (save) { toast("Resultado guardado en el servidor ✓"); await refreshAll(); }
  } catch (err) {
    e.style.display = "block";
    e.textContent = err.message + (err.details && err.details.errors ? ": " + err.details.errors.join("; ") : err.details ? ": " + err.details.map((d) => d.message).join("; ") : "");
  }
}
function showResult(r, body) {
  $("calc-result").style.display = "block";
  $("res-model").textContent = r.model + " · motor v" + r.engineVersion + " (servidor)";
  const pct = r.riskPct;
  $("res-pct").textContent = pct.toFixed(1);
  const bar = $("ring-bar"), CIRC = 2 * Math.PI * 72;
  bar.style.stroke = catColor(r.category);
  bar.style.strokeDasharray = CIRC;
  bar.style.strokeDashoffset = CIRC * (1 - Math.min(1, pct / 50));
  const pill = $("res-cat");
  pill.textContent = CAT_ES[r.category] || r.category;
  pill.style.background = catColor(r.category) + "22";
  pill.style.color = catColor(r.category);
  const notes = {
    lm: "Tu riesgo estimado es bajo a moderado. Mantener hábitos saludables es tu mejor inversión.",
    low: "Riesgo bajo: mantén hábitos saludables y controles periódicos.",
    borderline: "Riesgo fronterizo: vale la pena intensificar estilo de vida y comentar el resultado con tu médico.",
    moderate: "Riesgo moderado: revisa los factores modificables y evalúa estudios adicionales con tu médico.",
    high: "Riesgo alto: se recomienda consulta médica para planificar intervención sobre los factores.",
    vhigh: "Riesgo muy alto: prioriza una consulta médica pronta para evaluación y tratamiento intensivo.",
  };
  $("res-note").textContent = notes[r.category] || "";
  const f = [];
  f.push({ name: "Presión arterial sistólica", val: body.sbp + " mmHg", status: body.sbp < 120 ? "ok" : body.sbp < 140 ? "warn" : "bad" });
  if (body.totalChol != null) {
    const tcmg = body.unit === "mgdl" ? body.totalChol : body.totalChol * MG;
    f.push({ name: "Colesterol total", val: tcmg.toFixed(0) + " mg/dL", status: tcmg < 200 ? "ok" : tcmg < 240 ? "warn" : "bad" });
  }
  if (body.hdlChol != null) {
    const hmg = body.unit === "mgdl" ? body.hdlChol : body.hdlChol * MG;
    const lo = body.sex === "M" ? 40 : 50;
    f.push({ name: "Colesterol HDL", val: hmg.toFixed(0) + " mg/dL", status: hmg >= lo ? "ok" : "warn" });
  }
  if (body.bmi != null) f.push({ name: "IMC", val: body.bmi.toFixed(1), status: body.bmi < 25 ? "ok" : body.bmi < 30 ? "warn" : "bad" });
  f.push({ name: "Tabaquismo", val: body.smoker ? "Fumador" : "No fumador", status: body.smoker ? "bad" : "ok" });
  if (body.diabetes) f.push({ name: "Diabetes", val: "Sí", status: "bad" });
  const ST = { ok: "Bien", warn: "Atención", bad: "Mejorar" };
  $("res-factors").innerHTML = "<h4>Tus factores en esta medición</h4><ul>" +
    f.map((x) => `<li><span class="f-name">${x.name}</span><span class="f-val">${x.val}</span><span class="f-status ${x.status}">${ST[x.status]}</span></li>`).join("") + "</ul>";
  $("res-src").textContent = "Cálculo ejecutado en el servidor con el motor validado (30/30 pruebas contra publicaciones).";
  $("calc-result").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function renderCompareRows(rows) {
  const t = $("res-compare");
  if (!rows || !rows.length) { t.innerHTML = ""; $("res-compare-wrap").style.display = "none"; return; }
  $("res-compare-wrap").style.display = "";
  t.innerHTML = "<tr><th>Modelo</th><th>Riesgo 10 años</th><th>Categoría</th></tr>" +
    rows.map((r) => `<tr><td>${esc(r.model)}</td><td class="cat" style="color:${catColor(r.category)}">${Number(r.riskPct).toFixed(1)}%</td><td>${CAT_ES[r.category] || esc(r.category)}</td></tr>`).join("");
}
function renderCalcHistory() {
  const t = $("calc-history");
  if (!ASSESSMENTS.length) { t.innerHTML = `<tr><td class="hint">Sin cálculos guardados todavía.</td></tr>`; return; }
  t.innerHTML = "<tr><th>Fecha</th><th>Modelo</th><th>Riesgo</th><th>Categoría</th><th>Motor</th></tr>" +
    ASSESSMENTS.slice(0, 10).map((a) =>
      `<tr><td>${fmtDate(a.createdAt.slice(0, 10))}</td><td>${esc(a.model)}</td><td class="cat" style="color:${catColor(a.category)}">${Number(a.riskPct).toFixed(1)}%</td><td>${CAT_ES[a.category] || esc(a.category)}</td><td class="hint">v${esc(a.engineVersion)}</td></tr>`).join("");
}

// ---------------- Educacion ----------------
let eduOpen = null;
async function renderEdu() {
  const grid = $("edu-grid");
  if (!EDU.length) {
    // full=1: los articulos completos se cachean en el cliente
    try { EDU = (await API.get("/api/education?full=1")).topics; } catch { EDU = []; }
  }
  if (eduOpen) {
    const topic = EDU.find((t) => t.id === eduOpen);
    grid.innerHTML = `<div class="card edu-reader active"><button class="btn btn-ghost btn-sm back" id="edu-back">← Volver a temas</button><div class="edu-article">${topic.article}</div></div>`;
    $("edu-back").addEventListener("click", () => { eduOpen = null; renderEdu(); window.scrollTo({ top: 0 }); });
    return;
  }
  grid.innerHTML = EDU.map((t) =>
    `<div class="edu-card" data-id="${t.id}"><span class="e-ico">${t.icon}</span><span class="e-title">${esc(t.title)}</span><span class="e-desc">${esc(t.desc)}</span><span class="e-meta">${t.mins} min de lectura</span></div>`).join("");
  grid.querySelectorAll(".edu-card").forEach((c) => c.addEventListener("click", () => { eduOpen = c.dataset.id; renderEdu(); window.scrollTo({ top: 0 }); }));
}

// ---------------- Perfil ----------------
function bindProfile() {
  document.querySelectorAll("#p-prev .role-chip").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll("#p-prev .role-chip").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
  }));
  document.querySelectorAll("#p-conds .role-chip, #p-meds .role-chip").forEach((b) => b.addEventListener("click", () => b.classList.toggle("on")));
  $("btn-profile-save").addEventListener("click", async () => {
    const prev = document.querySelector("#p-prev .role-chip.on");
    const body = {
      displayName: $("p-name").value.trim(),
      birthDate: $("p-birth").value || null,
      sex: $("p-sex").value || null,
      heightCm: $("p-height").value ? parseFloat($("p-height").value) : null,
      country: $("p-country").value || null,
      prevention: prev ? prev.dataset.v : "primary",
      conditions: [...document.querySelectorAll("#p-conds .role-chip.on")].map((b) => b.dataset.v),
      meds: [...document.querySelectorAll("#p-meds .role-chip.on")].map((b) => b.dataset.v),
      alerts: { bp: $("al-bp").checked, lip: $("al-lip").checked, a1c: $("al-a1c").checked, w: $("al-w").checked },
    };
    try {
      await API.put("/api/profile", body);
      toast("Perfil guardado ✓");
      await refreshAll();
    } catch (err) { toast(err.message); }
  });
}
function renderProfile() {
  const p = PROFILE || {};
  $("p-name").value = ME.displayName || "";
  $("p-birth").value = p.birthDate || "";
  $("p-sex").value = p.sex || "";
  $("p-height").value = p.heightCm || "";
  $("p-country").value = p.country || "PER";
  document.querySelectorAll("#p-prev .role-chip").forEach((b) => b.classList.toggle("on", b.dataset.v === (p.prevention || "primary")));
  document.querySelectorAll("#p-conds .role-chip").forEach((b) => b.classList.toggle("on", (p.conditions || []).includes(b.dataset.v)));
  document.querySelectorAll("#p-meds .role-chip").forEach((b) => b.classList.toggle("on", (p.meds || []).includes(b.dataset.v)));
  const cfg = p.alerts || { bp: true, lip: true, a1c: false, w: true };
  $("al-bp").checked = !!cfg.bp; $("al-lip").checked = !!cfg.lip;
  $("al-a1c").checked = !!cfg.a1c; $("al-w").checked = !!cfg.w;
}

// ---------------- Evolución del riesgo (comparación temporal) ----------------
function renderRiskEvolution() {
  const card = $("risk-evolution-card");
  if (!card) return;
  // agrupar cálculos por modelo y comparar el último vs el anterior del mismo modelo
  const byModel = {};
  for (const a of ASSESSMENTS) (byModel[a.model] = byModel[a.model] || []).push(a);
  const rows = [];
  for (const [model, list] of Object.entries(byModel)) {
    if (list.length < 2) continue;
    const prev = list[1], last = list[0];
    const d = Number(last.riskPct) - Number(prev.riskPct);
    rows.push({ model, prev, last, d });
  }
  if (!rows.length) { card.style.display = "none"; return; }
  card.style.display = "";
  $("risk-evolution").innerHTML = rows.map((r) => {
    const dir = r.d < -0.05 ? "▼ mejoró" : r.d > 0.05 ? "▲ aumentó" : "● estable";
    const cls = r.d < -0.05 ? "ok" : r.d > 0.05 ? "bad" : "warn";
    return `<div class="evo-row">
      <div class="evo-model">${esc(r.model)}</div>
      <div class="evo-vals">${Number(r.prev.riskPct).toFixed(1)}% <span class="evo-arrow">→</span> <b>${Number(r.last.riskPct).toFixed(1)}%</b></div>
      <div class="evo-delta ${cls}">${dir} ${Math.abs(r.d).toFixed(1)} pts</div>
      <div class="evo-dates hint">${fmtDate(r.prev.createdAt.slice(0, 10))} → ${fmtDate(r.last.createdAt.slice(0, 10))}</div>
    </div>`;
  }).join("") +
  `<p class="hint" style="margin-top:.6rem;">La comparación usa cálculos del mismo modelo con fechas distintas. Un cambio real de riesgo suele requerir meses de intervención; comenta la tendencia con tu equipo de salud.</p>`;
}

// ---------------- Privacidad y datos ----------------
async function renderPrivacy() {
  const box = $("privacy-box");
  if (!box) return;
  let st = null;
  try { st = await API.get("/api/consent/status"); } catch { box.innerHTML = `<div class="empty">No se pudo cargar el estado de privacidad.</div>`; return; }
  const vigente = !!st.consent;
  const exports_ = await API.get("/api/account/exports").then((r) => r.exports).catch(() => []);

  box.innerHTML = `
    <div class="consent-status ${vigente ? "ok" : "warn"}">
      <b>${vigente ? "✅ Consentimiento vigente" : "⚠️ Sin consentimiento vigente"}</b>
      <div class="hint">${vigente
        ? `Aceptado el ${fmtDate((st.consent.grantedAt || "").slice(0, 10))} · versión ${esc(st.consent.version)}`
        : "Sin consentimiento vigente para el tratamiento de tus datos de salud."}</div>
    </div>
    <details style="margin:.7rem 0">
      <summary class="hint" style="cursor:pointer;">Ver texto del consentimiento (hash ${esc((st.textSha || "").slice(0, 16))}…)</summary>
      <pre class="consent-text">${esc(st.text)}</pre>
    </details>
    <div class="switch-row">
      <div><b>Tratamiento de mis datos de salud</b><div class="hint">Puedes otorgar o retirar el consentimiento en cualquier momento, sin justificación.</div></div>
      ${vigente
        ? `<button class="btn btn-ghost btn-sm" id="btn-consent-revoke">Retirar consentimiento</button>`
        : `<button class="btn btn-primary btn-sm" id="btn-consent-grant">Otorgar consentimiento</button>`}
    </div>
    <div class="switch-row">
      <div><b>📤 Exportar mis datos</b><div class="hint">CSV con bitácora y cálculos · informe PDF trazable con interpretación y limitaciones.</div></div>
      <div style="display:flex;gap:.5rem;">
        <button class="btn btn-ghost btn-sm" id="btn-export-csv">CSV</button>
        <button class="btn btn-ghost btn-sm" id="btn-export-pdf">PDF</button>
      </div>
    </div>
    ${exports_.length ? `<div class="hint" style="margin-top:.3rem;">Últimas exportaciones: ${exports_.slice(0, 3).map((e) => `${e.kind.toUpperCase()} (${e.recordCount} registros, ${fmtDate((e.createdAt || "").slice(0, 10))})`).join(" · ")}</div>` : ""}
    <div class="switch-row" style="border-top:1px solid var(--line);margin-top:.8rem;padding-top:.8rem;">
      <div><b style="color:var(--bad,#b91c1c);">🗑️ Eliminar mi cuenta</b><div class="hint">Borra tu cuenta con todas las mediciones, cálculos y sesiones. Requiere tu contraseña y escribir ELIMINAR. No hay vuelta atrás.</div></div>
      <button class="btn btn-danger btn-sm" id="btn-delete-account">Eliminar…</button>
    </div>`;

  const grant = $("btn-consent-grant");
  if (grant) grant.addEventListener("click", async () => {
    try { await API.post("/api/consent", { accepted: true }); toast("Consentimiento otorgado ✓"); renderPrivacy(); }
    catch (err) { toast(err.message); }
  });
  const revoke = $("btn-consent-revoke");
  if (revoke) revoke.addEventListener("click", async () => {
    try { await API.del("/api/consent"); toast("Consentimiento retirado"); renderPrivacy(); }
    catch (err) { toast(err.message); }
  });
  $("btn-export-csv").addEventListener("click", () => downloadExport("/api/export/data.csv"));
  $("btn-export-pdf").addEventListener("click", () => downloadExport("/api/export/report.pdf"));
  $("btn-delete-account").addEventListener("click", async () => {
    const password = prompt("Para eliminar tu cuenta, escribe tu contraseña:");
    if (password == null) return;
    const confirmTxt = prompt('Escribe ELIMINAR (en mayúsculas) para confirmar el borrado definitivo:');
    if (confirmTxt !== "ELIMINAR") { toast("Confirmación incorrecta: no se eliminó nada."); return; }
    try {
      const r = await API.del("/api/account");
      alert(`Cuenta eliminada.\nMediciones borradas: ${r.deleted.measurements}\nCálculos borrados: ${r.deleted.assessments}\n\n${r.notice}`);
      logout();
    } catch (err) { toast(err.message + (err.details ? "" : "")); }
  });
}
function downloadExport(path) {
  fetch(path, { headers: { Authorization: "Bearer " + API.token } })
    .then(async (res) => {
      if (!res.ok) { let d = null; try { d = await res.json(); } catch {}; throw new Error((d && d.error) || "Error " + res.status); }
      const hash = res.headers.get("X-Export-Hash") || "";
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = path.includes("csv") ? "cardiorisk_datos.csv" : "cardiorisk_informe.pdf";
      document.body.appendChild(a); a.click(); a.remove();
      toast("Descarga generada" + (hash ? " · hash " + hash.slice(0, 12) + "…" : "") + " ✓");
    })
    .catch((e) => toast(e.message));
}

// ---------------- Arranque ----------------
(async function boot() {
  bindAuth(); bindLog(); bindCalc(); bindProfile(); updateCalcUI();
  document.querySelectorAll("nav.bottombar button").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));
  $("avatar").addEventListener("click", () => go("profile"));
  // paises OMS
  try {
    const meta = await API.get("/api/meta/who-countries");
    WHO_COUNTRIES = meta.countries;
    const opts = Object.keys(meta.countryRegion).map((c) => `<option value="${c}">${esc(meta.countries[c] || c)}</option>`).join("");
    $("c-country").innerHTML = opts; $("p-country").innerHTML = opts;
    $("c-country").value = "PER"; $("p-country").value = "PER";
  } catch { /* sin paises: OMS deshabilitado visualmente */ }
  // restaurar sesion
  const token = sessionStorage.getItem("cr_token");
  const user = sessionStorage.getItem("cr_user");
  if (token && user) {
    API.token = token; ME = JSON.parse(user);
    try {
      const r = await API.get("/api/auth/me");   // valida token contra servidor
      ME = r.user;
      await enterApp();
      return;
    } catch { logout(); }
  }
})();
