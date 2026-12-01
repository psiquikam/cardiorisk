// ============================================================================
// CardioRisk - Servidor principal (API REST + SPA estatica)
// Produccion: NODE_ENV=production, JWT_SECRET fuerte, helmet, rate-limit, CORS
// ============================================================================
"use strict";
require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const path = require("node:path");
const fs = require("node:fs");

const { createPool, migrate } = require("./db");
const authRoutes = require("./routes/auth");
const { profileRoutes, measurementRoutes } = require("./routes/data");
const riskRoutes = require("./routes/risk");
const miscRoutes = require("./routes/misc");
const privacyRoutes = require("./routes/privacy");
const { accountRoutes } = require("./routes/privacy");
const exportRoutes = require("./routes/export");
const { assignReqId, requestLogger, errorHandler } = require("./middleware");

const APP_VERSION = require("../package.json").version;

const PORT = parseInt(process.env.PORT || "3000", 10);
const IS_PROD = process.env.NODE_ENV === "production";

// ---- validacion de configuracion en arranque (fail-fast) ----
if (IS_PROD && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
  console.error("FATAL: JWT_SECRET debe tener al menos 32 caracteres en produccion");
  process.exit(1);
}
if (!process.env.JWT_SECRET) {
  // solo desarrollo local
  process.env.JWT_SECRET = "dev-only-secret-change-me-dev-only-secret!!";
}

function buildApp(pool) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  // seguridad y parsing
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"], // estilos inline del SPA
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  }));
  app.use(cors({ origin: process.env.CORS_ORIGIN || false, credentials: false }));
  app.use(express.json({ limit: "64kb" }));

  // rate limits: login/registro mas estricto que API general
  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false,
    message: { error: "Demasiados intentos; espera unos minutos" } });
  const apiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 240, standardHeaders: true, legacyHeaders: false,
    message: { error: "Demasiadas peticiones por minuto" } });

  // logging con request id
  app.use(assignReqId, requestLogger(console));

  // ---- API ----
  app.use("/api/auth", authLimiter, authRoutes(pool));
  app.use("/api", apiLimiter);
  app.use("/api/profile", profileRoutes(pool));
  app.use("/api/measurements", measurementRoutes(pool));
  app.use("/api/risk", riskRoutes(pool));
  app.use("/api/consent", privacyRoutes(pool));
  app.use("/api/account", accountRoutes(pool));
  app.use("/api/export", exportRoutes(pool));
  app.use("/api", miscRoutes(pool));

  // ---- health probes (para Docker/K8s) ----
  app.get("/api/health", async (_req, res) => {
    try {
      const t0 = Date.now();
      await pool.query("SELECT 1");
      res.json({ status: "ok", db: "up", dbLatencyMs: Date.now() - t0, uptime: Math.round(process.uptime()), version: APP_VERSION });
    } catch (e) {
      res.status(503).json({ status: "degraded", db: "down" });
    }
  });

  // ---- SPA estatica ----
  const WEB_DIR = path.join(__dirname, "..", "web");
  app.use(express.static(WEB_DIR, { maxAge: IS_PROD ? "1h" : 0, index: "index.html" }));
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    const index = path.join(WEB_DIR, "index.html");
    if (fs.existsSync(index)) return res.sendFile(index);
    res.status(404).json({ error: "frontend no compilado" });
  });

  // 404 API + errores
  app.use("/api", (req, res) => res.status(404).json({ error: "Ruta no encontrada", reqId: req.id }));
  app.use(errorHandler(console));
  return app;
}

// ---- arranque ----
async function main() {
  const pool = createPool();
  await migrate(pool, console);
  const app = buildApp(pool);
  const server = app.listen(PORT, () => {
    console.log(JSON.stringify({ t: new Date().toISOString(), msg: "CardioRisk API escuchando", port: PORT, env: process.env.NODE_ENV || "development" }));
  });
  // apagado elegante (SIGTERM en contenedores)
  const shutdown = async (sig) => {
    console.log(JSON.stringify({ msg: `recibido ${sig}, cerrando` }));
    server.close(async () => { await pool.end(); process.exit(0); });
    setTimeout(() => process.exit(1), 8000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  return { server, pool };
}

// si se ejecuta directo (no desde tests): arrancar
if (require.main === module) {
  main().catch((e) => {
    console.error("FATAL arranque:", e.message);
    process.exit(1);
  });
}

module.exports = { buildApp, main };
