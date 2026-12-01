// ============================================================================
// CardioRisk - Rutas: /api/auth (registro, login, logout, /me)
// ============================================================================
"use strict";
const express = require("express");
const { z } = require("zod");
const { q } = require("../db");
const { hashPassword, verifyPassword, issueSession, requireAuth, revoke } = require("../auth");
const { asyncH, validateBody } = require("../middleware");

const registerSchema = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_.-]{3,30}$/,
    "usuario: 3-30 caracteres, letras minusculas, numeros, . _ -"),
  displayName: z.string().trim().min(1).max(60),
  password: z.string().min(8, "contrasena minimo 8 caracteres").max(128),
});

const loginSchema = z.object({
  username: z.string().trim().toLowerCase(),
  password: z.string().min(1),
});

function publicUser(u) {
  return { id: u.id, username: u.username, displayName: u.display_name, createdAt: u.created_at };
}

module.exports = function authRoutes(pool) {
  const r = express.Router();

  r.post("/register", validateBody(registerSchema), asyncH(async (req, res) => {
    const { username, displayName, password } = req.body;
    const existing = await q.getUserByUsername(pool, username);
    if (existing) return res.status(409).json({ error: "Ese nombre de usuario ya esta en uso" });
    const user = await q.createUser(pool, { username, displayName, passwordHash: hashPassword(password) });
    const token = await issueSession(pool, user);
    res.status(201).json({ user: publicUser(user), token });
  }));

  r.post("/login", validateBody(loginSchema), asyncH(async (req, res) => {
    const { username, password } = req.body;
    const user = await q.getUserByUsername(pool, username);
    // mismo coste y mensaje exista o no el usuario (evita enumeracion de cuentas)
    const stored = user ? user.password_hash : hashPassword("timing-equalizer");
    const ok = verifyPassword(password, stored) && !!user;
    if (!ok) return res.status(401).json({ error: "Usuario o contrasena incorrectos" });
    const token = await issueSession(pool, user);
    res.json({ user: publicUser(user), token });
  }));

  r.post("/logout", requireAuth(pool), asyncH(async (req, res) => {
    await revoke(pool, req.user.jti);
    res.json({ ok: true });
  }));

  r.get("/me", requireAuth(pool), asyncH(async (req, res) => {
    const user = await q.getUserById(pool, req.user.id);
    if (!user) return res.status(401).json({ error: "Usuario no encontrado" });
    res.json({ user: publicUser(user) });
  }));

  return r;
};
