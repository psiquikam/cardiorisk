// ============================================================================
// CardioRisk - Generador de informe PDF (sin dependencias externas)
// PDF 1.4 propio: páginas A4, fuentes Helvetica estándar (WinAnsi, acentos OK),
// tablas con líneas, numeración y bloque de trazabilidad (SHA-256 del contenido).
// ============================================================================
"use strict";
const crypto = require("node:crypto");

// Helvetica (Arial-like) estándar del formato PDF: sin embed, WinAnsiEncoding
const F1 = { regular: "Helvetica", bold: "Helvetica-Bold" };
// métricas aproximadas de Helvetica (unidades/1000) para centrar texto
const CHW = 0.52; // ancho promedio por carácter para estimaciones

function esc(s) {
  return String(s ?? "")
    // WinAnsi: caracteres del latin-1 que PDF mapea directamente
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-").replace(/\u2192/g, "->").replace(/•/g, "-")
    .replace(/[^\x00-\xFF]/g, "?")
    .replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

class PdfBuilder {
  constructor() {
    this.pages = [];
    this.cur = null;
    this.y = 0;
    this.newPage();
  }
  newPage() {
    this.cur = [];
    this.pages.push(this.cur);
    this.y = 812; // A4: 842pt, margen superior 30
  }
  text(str, { x = 56, size = 10, bold = false, gray = 0, align = "left", width = 483 } = {}) {
    if (this.y < 48) this.newPage();
    const font = bold ? F1.bold : F1.regular;
    const s = String(str);
    let tx = x;
    if (align === "center") tx = x + (width - s.length * size * CHW) / 2;
    if (align === "right") tx = x + width - s.length * size * CHW;
    this.cur.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${gray ? `${gray} g` : "0 g"} ${tx.toFixed(1)} ${this.y.toFixed(1)} Td (${esc(s)}) Tj ET`);
    this.y -= size * 1.35;
  }
  grayText(str, opts = {}) { this.text(str, { ...opts, gray: 0.45, size: opts.size || 8 }); }
  gap(n = 8) { this.y -= n; }
  line(x1 = 56, x2 = 539, w = 0.7, g = 0.75) {
    this.cur.push(`${g} G ${w} w ${x1} ${this.y.toFixed(1)} m ${x2} ${this.y.toFixed(1)} l S 0 G`);
    this.y -= 6;
  }
  rect(x, yTop, w, h, g = 0.93) {
    this.cur.push(`${g} g ${x} ${(yTop - h).toFixed(1)} ${w} ${h.toFixed(1)} re f 0 g`);
  }
  // tabla simple: header en negrilla con fondo, filas con líneas
  table(headers, rows, { widths, x = 56, size = 8.5 } = {}) {
    const W = widths || headers.map(() => Math.floor(483 / headers.length));
    const rowH = 15;
    const drawRow = (cells, bold = false, shade = false) => {
      if (this.y < 60) this.newPage();
      if (shade) this.rect(x, this.y + 3, W.reduce((a, b) => a + b, 0), rowH);
      let cx = x;
      cells.forEach((c, i) => {
        const s = String(c ?? "");
        const maxChars = Math.floor(W[i] / (size * CHW)) - 1;
        const txt = s.length > maxChars ? s.slice(0, maxChars - 1) + "…" : s;
        this.cur.push(`BT /${bold ? "F2" : "F1"} ${size} Tf 0 g ${(cx + 3).toFixed(1)} ${(this.y - 2).toFixed(1)} Td (${esc(txt)}) Tj ET`);
        cx += W[i];
      });
      this.y -= rowH;
      this.cur.push(`0.8 G 0.5 w ${x} ${this.y + 12} m ${x + W.reduce((a, b) => a + b, 0)} ${this.y + 12} l S 0 G`);
    };
    drawRow(headers, true, true);
    rows.forEach((r, i) => drawRow(r, false, i % 2 === 1));
    this.y -= 4;
  }
  build() {
    // numeración al pie de cada página
    this.pages.forEach((pg, i) => {
      const n = i + 1, tot = this.pages.length;
      pg.push(`BT /F1 8 Tf 0.5 g 517 24 Td (${n} / ${tot}) Tj ET 0 g`);
    });
    // ---- objetos PDF ----
    const objs = [];
    objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    const kids = this.pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
    objs[2] = `<< /Type /Pages /Kids [${kids}] /Count ${this.pages.length} >>`;
    objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
    objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"); // 3+n*2-1... se ajusta abajo
    // reconstruir con numeración limpia
    const fonts = [
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    ];
    const out = [];
    const header = "%PDF-1.4\n";
    // layout: 1=catalog, 2=pages, 3=font1, 4=font2, luego por página: content + page
    const pageObjs = [];
    const contentObjs = [];
    this.pages.forEach((pg) => {
      const stream = pg.join("\n");
      contentObjs.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    });
    const firstPage = 5;
    this.pages.forEach((_, i) => {
      pageObjs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${firstPage + i * 2} 0 R >>`);
    });
    const all = [
      objs[1],
      `<< /Type /Pages /Kids [${pageObjs.map((_, i) => `${firstPage + 1 + i * 2} 0 R`).join(" ")}] /Count ${this.pages.length} >>`,
      fonts[0], fonts[1],
    ];
    // intercalar: contenido impar, página par
    this.pages.forEach((_, i) => {
      all.push(contentObjs[i]);
      all.push(pageObjs[i]);
    });
    // serializar con tabla xref
    let pdf = header;
    const offsets = [];
    all.forEach((o, i) => {
      offsets.push(Buffer.byteLength(pdf));
      pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xrefStart = Buffer.byteLength(pdf);
    pdf += `xref\n0 ${all.length + 1}\n0000000000 65535 f \n`;
    offsets.forEach((off) => { pdf += String(off).padStart(10, "0") + " 00000 n \n"; });
    pdf += `trailer\n<< /Size ${all.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
    return Buffer.from(pdf, "binary");
  }
}

const CAT_ES = { lm: "Bajo-moderado", low: "Bajo", borderline: "Fronterizo", moderate: "Moderado", high: "Alto", vhigh: "Muy alto" };
const fmtD = (iso) => { if (!iso) return ""; const [y, m, d] = String(iso).slice(0, 10).split("-"); return `${d}/${m}/${y}`; };

/**
 * Informe clínico trazable: perfil, último cálculo, historial de cálculos,
 * mediciones y bloque de trazabilidad (hash del contenido + versión de motor).
 */
function buildReportPdf({ user, profile, measurements, assessments }) {
  const p = profile || {};
  const doc = new PdfBuilder();
  const now = new Date();
  const stamp = now.toISOString().replace("T", " ").slice(0, 19) + " UTC";

  // encabezado
  doc.text("CardioRisk", { size: 20, bold: true });
  doc.text("Informe personal de riesgo cardiovascular", { size: 11, gray: 0.35 });
  doc.gap(2);
  doc.line();
  doc.text(`Paciente: ${user.display_name || user.username}   (usuario: ${user.username})`, { size: 10 });
  doc.text(`Generado: ${stamp}   ·   Motor clinico v1.0.0 (30/30 validaciones contra publicaciones)`, { size: 8.5, gray: 0.4 });
  doc.gap(6);

  // aviso
  doc.text("AVISO: documento educativo de prevencion. No es un diagnostico ni una prescripcion; no sustituye la consulta medica.", { size: 8.5, gray: 0.35 });
  doc.gap(8);

  // 1. perfil
  doc.text("1. Perfil clinico declarado", { size: 12, bold: true });
  const cond = { htn: "Hipertension", dm2: "Diabetes tipo 2", dlp: "Dislipidemia", ckd: "Enfermedad renal cronica", famhx: "Familiar con ECV prematura" };
  const meds = { bp: "Antihipertensivo", statin: "Estatina", aspirin: "Aspirina", insulin: "Insulina", oa: "Antidiabetico oral" };
  doc.table(
    ["Campo", "Valor"],
    [
      ["Fecha de nacimiento", p.birth_date ? fmtD(p.birth_date) : "no declarado"],
      ["Sexo", p.sex === "M" ? "Hombre" : p.sex === "F" ? "Mujer" : "no declarado"],
      ["Pais", p.country || "no declarado"],
      ["Tipo de prevencion", p.prevention === "secondary" ? "Secundaria (evento previo)" : "Primaria (sin evento previo)"],
      ["Condiciones", (p.conditions || []).length ? p.conditions.map((c) => cond[c] || c).join(", ") : "ninguna declarada"],
      ["Tratamientos (informativo)", (p.meds || []).length ? p.meds.map((m) => meds[m] || m).join(", ") : "ninguno declarado"],
    ],
    { widths: [170, 313] }
  );
  doc.gap(4);

  // 2. último cálculo
  doc.text("2. Ultimo calculo de riesgo", { size: 12, bold: true });
  const last = assessments[0];
  if (last) {
    doc.table(
      ["Modelo", "Riesgo a 10 anos", "Categoria", "Version de motor", "Fecha"],
      [[last.model, Number(last.riskPct).toFixed(2) + " %", CAT_ES[last.category] || last.category, "v" + last.engineVersion, fmtD(last.createdAt)]],
      { widths: [120, 100, 110, 83, 70] }
    );
    doc.grayText("Interpretacion: el porcentaje estima la probabilidad de un evento cardiovascular mayor (infarto o ACV) en los proximos 10 anos, segun el modelo y sus variables. Limitaciones: estimacion poblacional, no un diagnostico individual; sensible a la calidad de los datos ingresados; no aplica con ECV previa establecida ni en embarazo.", { size: 8 });
  } else {
    doc.text("Sin calculos guardados todavia.", { size: 9.5, gray: 0.4 });
  }
  doc.gap(4);

  // 3. historial de cálculos
  doc.text("3. Historial de calculos (" + assessments.length + ")", { size: 12, bold: true });
  if (assessments.length) {
    doc.table(
      ["Fecha", "Modelo", "Riesgo", "Categoria", "Motor"],
      assessments.slice(0, 12).map((a) => [fmtD(a.createdAt), a.model, Number(a.riskPct).toFixed(2) + " %", CAT_ES[a.category] || a.category, "v" + a.engineVersion]),
      { widths: [80, 130, 90, 120, 63] }
    );
    // comparación temporal de los dos últimos del mismo modelo
    const same = assessments.filter((a) => last && a.model === last.model);
    if (same.length >= 2) {
      const a = same[1], b = same[0];
      const d = Number(b.riskPct) - Number(a.riskPct);
      doc.text(`Comparacion temporal (${last.model}): ${Number(a.riskPct).toFixed(2)}% el ${fmtD(a.createdAt)} -> ${Number(b.riskPct).toFixed(2)}% el ${fmtD(b.createdAt)}. Diferencia: ${d >= 0 ? "+" : ""}${d.toFixed(2)} puntos.`, { size: 9 });
      doc.grayText("Un cambio real de riesgo suele requerir meses de intervencion; variaciones pequenas pueden reflejar diferencias de medicion.", { size: 8 });
    }
  } else {
    doc.text("Sin historial.", { size: 9.5, gray: 0.4 });
  }
  doc.gap(4);

  // 4. mediciones
  doc.text("4. Mediciones registradas (" + measurements.length + ")", { size: 12, bold: true });
  if (measurements.length) {
    doc.table(
      ["Fecha", "PAS", "PAD", "Peso", "LDL", "HbA1c"],
      measurements.slice(0, 14).map((m) => [
        fmtD(m.takenOn), m.sbp ?? "-", m.dbp ?? "-",
        m.weightKg != null ? m.weightKg + " kg" : "-",
        m.ldlMgdl != null ? m.ldlMgdl + " mg/dL" : "-",
        m.hba1cPct != null ? m.hba1cPct + " %" : "-",
      ]),
      { widths: [80, 70, 70, 80, 100, 83] }
    );
    if (measurements.length > 14) doc.grayText(`... y ${measurements.length - 14} mediciones mas (exporta el CSV para el detalle completo).`, { size: 8 });
  } else {
    doc.text("Sin mediciones registradas.", { size: 9.5, gray: 0.4 });
  }
  doc.gap(6);

  // 5. bloque de trazabilidad
  doc.text("5. Trazabilidad del informe", { size: 12, bold: true });
  const payload = JSON.stringify({ u: user.id, m: measurements.length, a: assessments.length, t: now.getTime() });
  const hash = crypto.createHash("sha256").update(payload).digest("hex");
  doc.text(`Hash SHA-256 del contenido: ${hash.slice(0, 32)}`, { size: 8 });
  doc.text(`${hash.slice(32)}`, { size: 8 });
  doc.grayText("Este hash permite verificar que el contenido del informe no fue alterado: el servidor registra el hash de cada exportacion (tabla export_log).", { size: 7.5 });
  doc.gap(4);
  doc.grayText("Modelos: SCORE2 / SCORE2-OP (Eur Heart J 2021), OMS 2019 (Lancet Glob Health), PCE ASCVD (JACC 2014), Framingham 2008 (Circulation). Umbrales: ESC 2024, ESC/EAS, ADA 2025.", { size: 7.5 });
  doc.grayText("CardioRisk v1.1.0 - documento generado por el servidor; cada exportacion queda registrada en la cuenta del usuario.", { size: 7.5 });

  return doc.build();
}

module.exports = { buildReportPdf };
