// ============================================================================
// CardioRisk - Middleware de produccion
// ============================================================================
"use strict";
const crypto = require("node:crypto");
const { ZodError } = require("zod");

// envuelve handlers async y captura rechazos (evita crashes no manejados)
const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// request id + log estructurado por peticion (una linea JSON por request)
function requestLogger(logger = console) {
  return (req, res, next) => {
    const start = process.hrtime.bigint();
    res.on("finish", () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      logger.log(JSON.stringify({
        t: new Date().toISOString(), reqId: req.id, method: req.method,
        url: req.originalUrl, status: res.statusCode, ms: Math.round(ms * 10) / 10,
        user: req.user ? req.user.username : null,
      }));
    });
    next();
  };
}

function assignReqId(req, _res, next) {
  req.id = crypto.randomUUID();
  next();
}

// manejador central de errores: nunca filtra stacktraces al cliente
function errorHandler(logger = console) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    const reqId = req.id || "n/a";
    if (err instanceof ZodError) {
      return res.status(400).json({
        error: "Datos de entrada invalidos",
        reqId,
        details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }
    if (err.name === "CalcError") {
      return res.status(422).json({ error: err.message, reqId, details: err.details });
    }
    // violaciones de BD esperadas (unique, check)
    if (err.code === "23505") return res.status(409).json({ error: "El recurso ya existe", reqId });
    if (err.code === "23514") return res.status(422).json({ error: "Valores fuera de rango permitido", reqId });
    logger.error(JSON.stringify({ t: new Date().toISOString(), reqId, err: err.message, stack: err.stack }));
    return res.status(500).json({ error: "Error interno del servidor", reqId });
  };
}

// valida body con esquema zod; en fallo lanza ZodError -> manejador central
const validateBody = (schema) => (req, _res, next) => {
  req.body = schema.parse(req.body);
  next();
};

module.exports = { asyncH, requestLogger, assignReqId, errorHandler, validateBody };
