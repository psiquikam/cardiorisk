// ============================================================================
// CardioRisk - Autenticacion: scrypt (node:crypto nativo) + JWT + sesiones BD
// scrypt con parametros OWASP (N=2^15, r=8, p=1, clave 64 bytes).
// JWT con jti registrado en BD => revocable (logout) y expiracion verificada.
// ============================================================================
"use strict";
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const { q } = require("../db");

const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 64, maxmem: 128 * 1024 * 1024 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const key = crypto.scryptSync(password, salt, SCRYPT.keylen, SCRYPT).toString("hex");
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt}$${key}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, salt, key] = stored.split("$");
    if (scheme !== "scrypt") return false;
    const calc = crypto.scryptSync(password, salt, parseInt(key.length / 2, 10),
      { N: parseInt(N), r: parseInt(r), p: parseInt(p), maxmem: SCRYPT.maxmem }).toString("hex");
    // comparacion en tiempo constante
    return crypto.timingSafeEqual(Buffer.from(calc, "hex"), Buffer.from(key, "hex"));
  } catch {
    return false;
  }
}

// ---------------- JWT con sesion en BD ----------------
function signToken(user, jti, ttlSeconds) {
  return jwt.sign(
    { sub: user.id, username: user.username, jti },
    process.env.JWT_SECRET,
    { expiresIn: ttlSeconds, issuer: "cardiorisk" }
  );
}

const TTL_SECONDS = 60 * 60 * 24 * 7; // 7 dias

async function issueSession(pool, user) {
  const jti = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + TTL_SECONDS * 1000);
  await q.createSession(pool, jti, user.id, expiresAt);
  return signToken(user, jti, TTL_SECONDS);
}

// middleware: extrae y valida Bearer token contra la BD (sesion revocable)
function requireAuth(pool) {
  return async (req, res, next) => {
    const h = req.headers.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : null;
    if (!token) return res.status(401).json({ error: "Se requiere token de acceso (Bearer)" });
    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET, { issuer: "cardiorisk" });
    } catch {
      return res.status(401).json({ error: "Token invalido o expirado" });
    }
    const sess = await q.getSession(pool, payload.jti);
    if (!sess || sess.revoked || new Date(sess.expires_at) < new Date()) {
      return res.status(401).json({ error: "Sesion revocada; inicia sesion de nuevo" });
    }
    req.user = { id: payload.sub, username: payload.username, jti: payload.jti };
    next();
  };
}

async function revoke(pool, jti) { await q.revokeSession(pool, jti); }
async function revokeAllUserSessions(pool, userId) { await q.revokeAllUserSessions(pool, userId); }

module.exports = { hashPassword, verifyPassword, issueSession, requireAuth, revoke, revokeAllUserSessions, TTL_SECONDS };
