# CardioRisk — plataforma full-stack de prevención cardiovascular

Aplicación web real (no maqueta): backend Node.js/Express + PostgreSQL + SPA vanilla,
con motor de cálculo cardiovascular **validado contra las publicaciones originales**
(SCORE2/SCORE2-OP, OMS 2019, ASCVD/PCE, Framingham 2008), autenticación con sesiones
revocables, bitácora clínica con tendencias, alertas por guías (ESC 2024, ESC/EAS, ADA)
y centro educativo. Todo en español, para pacientes, **sin prescribir medicamentos**.

```
┌────────────┐   REST/JSON    ┌─────────────────┐   SQL    ┌────────────┐
│  SPA web/  │ ─────────────▶ │  server/ Express │ ───────▶ │ PostgreSQL │
│ vanilla JS │ ◀───────────── │  auth·riesgo·BD  │ ◀─────── │   16       │
└────────────┘   JWT Bearer   │  zod·helmet·rl   │          └────────────┘
                              └─────────────────┘
```

## Stack

| Capa | Tecnología | Detalle |
|---|---|---|
| Frontend | HTML/CSS/JS vanilla (`web/`) | SPA sin build step; servida por el backend |
| API | Express 5 (`server/`) | zod para validación, helmet, rate-limit, logging JSON |
| Auth | scrypt (node:crypto) + JWT | sesiones revocables en BD (logout real) |
| BD | PostgreSQL 16 (`server/db/`) | migraciones versionadas en SQL, pool pg |
| Motor clínico | `server/engine/` | JS puro; 30/30 pruebas contra papers |
| Tests | node:test | integración real API+BD (26 tests) + motor (30 vectores) |
| Despliegue | Docker multi-stage + compose | usuario sin root, healthcheck, volumen PG |

## Puesta en marcha

### Desarrollo (Node + PostgreSQL local)

```bash
# 1. dependencias
npm install

# 2. BD (necesitas PostgreSQL corriendo y una base creada)
createdb cardiorisk

# 3. entorno
cp .env.example .env         # ajusta PGUSER/PGPASSWORD; JWT_SECRET solo obligatorio en prod

# 4. arrancar (las migraciones se aplican solas al inicio)
npm run dev                  # http://localhost:3000
```

### Producción con Docker (recomendado)

```bash
cp .env.example .env
# OBLIGATORIO: rellena JWT_SECRET y PGPASSWORD (openssl rand -hex 32)
docker compose up -d         # app + postgres + migraciones + healthchecks
docker compose logs -f app   # arrancando...
curl http://localhost:3000/api/health
```

La imagen corre como usuario sin privilegios, ejecuta migraciones al arrancar y
expone `/api/health` para balances/Kubernetes. PostgreSQL solo es accesible dentro de
la red interna de compose.

### Producción sin Docker

```bash
NODE_ENV=production JWT_SECRET=$(openssl rand -hex 32) \
PGPASSWORD=... npm start
```
Detrás de Nginx/Caddy con TLS (proxy → `PORT`), o directo con el `APP_PORT` expuesto.

## Pruebas

```bash
npm test                       # motor clínico + API (requiere PostgreSQL en PGPORT)
node --test tests/engine.test.js   # solo validación clínica (sin BD)
```

La suite del motor **falla si cualquier vector publicado no se reproduce**: el
ejemplo del abstract de SCORE2 (5,9% / 14,0% / 4,2% / 13,7%), los tests oficiales
de las PCE (2,76 / 7,01 / 5,08 / 7,95%), Framingham (13,53%), referencias OMS para
América Latina y pruebas de monotonía. Esto es un requisito de CI (`.github/workflows/ci.yml`).

## Estructura

```
server/
  index.js            servidor + SPA estática + shutdown elegante
  db/                 pool pg, migraciones SQL versionadas, queries nombradas
  auth/               scrypt + JWT con jti revocable en BD
  middleware/         reqId, logging JSON, errores, validación zod
  routes/             auth, profile, measurements, risk, misc (alerts/education/meta)
  engine/             motor de riesgo validado (calc_engine.js, who_data.js, service.js)
  services/alerts.js  reglas de alerta con cita de guía
web/                  SPA (index.html, app.css, app.js, edu-content.json)
tests/                engine.test.js (30) + api.test.js (15)
docker/  Dockerfile  docker-compose.yml  .github/workflows/ci.yml
docs/API.md           referencia del API REST
```

## Seguridad y privacidad

- Contraseñas: scrypt (N=2¹⁵, r=8, p=1) con salt por usuario, comparación en tiempo constante.
- Sesiones: JWT con `jti` registrado en BD → logout revoca de verdad; expiración 7 días.
- Endpoints privados requieren Bearer; rate-limit (30/15min en auth, 240/min API).
- Errores nunca exponen stacktraces; logging estructurado con request-id.
- Datos de salud solo en PostgreSQL (sin terceros, sin analítica).
- La app no prescribe medicamentos ni dosis: contenido educativo y alertas que
  siempre remiten al equipo de salud.

## Modelos y fuentes

| Modelo | Publicación | Edades |
|---|---|---|
| SCORE2 / SCORE2-OP | Eur Heart J 2021;42:2439-54 / 2455-67 | 40-69 / 70-89 |
| OMS 2019 (lab / sin lab) | Lancet Glob Health 2019;7:e1332-45 | 40-80 |
| ASCVD (PCE) | JACC 2014;63:2935-59 (Goff 2013) | 40-79 |
| Framingham 2008 | Circulation 2008;117:743-53 | 30-74 |

Cada bloque de coeficientes en `server/engine/` cita su fuente. Los datos OMS
(21 regiones, incluida América Latina) se generan por script desde las fuentes.

## Licencia y aviso

MIT. Herramienta educativa de prevención cardiovascular: no sustituye consulta
médica, no diagnostica y no prescribe tratamientos.

## Novedades v1.1.0 (privacidad, exportación y trazabilidad)

- **Consentimiento informado** otorgable/retirable (`/api/consent`) con texto versionado y hash SHA-256 inmutable.
- **Borrado de cuenta** con confirmación (`DELETE /api/account`): cascada completa + auditoría seudonimizada.
- **Exportación CSV** y **informe PDF trazable** (`/api/export/*`) con hash SHA-256 del archivo y registro en `export_log`.
- **Pista de auditoría** de acciones sensibles (consent.grant/revoke, export.*, account.delete).
- **Evolución del riesgo** (comparación temporal entre cálculos del mismo modelo) en la pantalla de inicio.
- **Limitaciones e interpretación** visibles junto a cada resultado y en el informe PDF.
- Migración `002_consent_exports_audit` (tablas consents, export_log, audit_log).
- Suite ampliada a 26 tests de integración + 30 vectores clínicos (56 verificaciones totales en las suites).

## Ajustes v1.1.1 (listo para la nube)

- **TLS para PostgreSQL gestionado**: `PGSSLMODE=require` activa la conexión cifrada hacia Neon y similares, sin afectar la ejecución local.
- `.dockerignore`: contexto de build mínimo, sin secretos ni `node_modules`.
- Licencia MIT explícita (`LICENSE`) y CI ajustado para funcionar sin versionar `package-lock.json` (`npm ci` con respaldo en `npm install`).
