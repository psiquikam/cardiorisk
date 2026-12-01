# CardioRisk — Referencia del API REST

Base URL: `http(s)://<host>[:3000]` · Formato JSON · Auth: `Authorization: Bearer <token>`

Errores estándar: `400` body inválido (zod, con `details[]`), `401` sin/inválido token,
`404` no existe, `409` duplicado, `422` valores fuera de rango clínico, `429` rate limit,
`500` error interno (con `reqId` para trazas).

---

## Salud

### `GET /api/health`
Público. Estado del servicio y latencia de BD (usado por Docker/K8s).
```json
{ "status": "ok", "db": "up", "dbLatencyMs": 3, "uptime": 120, "version": "1.1.0" }
```

---

## Autenticación

### `POST /api/auth/register`
Rate limit 30/15 min.
```json
{ "username": "carmen", "displayName": "Carmen Ruiz", "password": "min-8-caracteres" }
```
→ `201` `{ "user": { "id", "username", "displayName", "createdAt" }, "token": "<jwt>" }`
Errores: `409` usuario existente; `400` validación (usuario 3-30 `[a-z0-9_.-]`, contraseña ≥8).

### `POST /api/auth/login`
```json
{ "username": "carmen", "password": "..." }
```
→ `200` `{ "user": {...}, "token": "<jwt>" }` · `401` credenciales incorrectas
(mismo mensaje exista o no el usuario, para evitar enumeración).

### `POST /api/auth/logout` 🔒
Revoca la sesión (el token deja de valer inmediatamente). → `200 { "ok": true }`

### `GET /api/auth/me` 🔒
→ `200 { "user": { "id", "username", "displayName", "createdAt" } }`

---

## Perfil clínico

### `GET /api/profile` 🔒
→ `200 { "profile": { birthDate, sex, heightCm, country, escRegion, prevention,
conditions[], meds[], alerts{bp,lip,a1c,w}, updatedAt } }` (o `profile: null`)

### `PUT /api/profile` 🔒
Cualquier subconjunto de campos (merge/upsert):
```json
{
  "displayName": "Carmen Ruiz",
  "birthDate": "1976-04-12", "sex": "F", "heightCm": 162,
  "country": "PER", "escRegion": "moderate",
  "prevention": "secondary",
  "conditions": ["htn", "dm2"],
  "meds": ["statin"],
  "alerts": { "bp": true, "lip": true, "a1c": false, "w": true }
}
```
`prevention`: `primary|secondary` · `conditions`: `htn|dm2|dlp|ckd|famhx` ·
`meds`: `bp|statin|aspirin|insulin|oa` · `sex`: `M|F`

---

## Mediciones (bitácora)

### `GET /api/measurements?limit=365` 🔒
→ `200 { "measurements": [ { id, takenOn, sbp, dbp, weightKg, ldlMgdl, hba1cPct, source, createdAt } ] }`
(orden DESC por fecha; `source`: `manual|calc`)

### `POST /api/measurements` 🔒
Upsert por `(usuario, fecha, fuente)` — reenviar la misma fecha actualiza los campos
no nulos sin duplicar. Al menos un valor por body.
```json
{ "takenOn": "2026-11-25", "sbp": 128, "dbp": 80, "weightKg": 79, "ldlMgdl": 110, "hba1cPct": 5.6 }
```
→ `201 { "measurement": {...} }`

### `DELETE /api/measurements/{id}` 🔒
→ `200 { "ok": true }` · `404` si no es tuya o no existe.

---

## Riesgo cardiovascular (cálculo en servidor)

### `POST /api/risk/compute` 🔒
Ejecuta el modelo en el **servidor** (motor validado; nunca se confía en el cliente).

```json
{
  "model": "score2",
  "age": 55, "sex": "M", "sbp": 140,
  "smoker": true, "diabetes": false, "bpTreated": false,
  "region": "moderate",
  "country": "MEX",
  "race": "white",
  "unit": "mmol",
  "totalChol": 5.5, "hdlChol": 1.3, "ldlChol": 3.0,
  "bmi": 27,
  "save": false, "alsoLog": false, "takenOn": "2026-11-25"
}
```

- `model`: `score2` (40-69) · `score2_op` (70-89) · `who_lab` / `who_nonlab` (40-80,
  requieren `country` ISO-3) · `ascvd` (40-79, requiere `race`) · `frs` (30-74)
- `unit`: `mmol` (por defecto) o `mgdl` para colesteroles — el servidor normaliza
- `save: true` persiste el cálculo; `alsoLog: true` además crea la medición del día

→ `200`
```json
{
  "result": {
    "model": "SCORE2", "riskPct": 4.22, "category": "lm",
    "engineVersion": "1.0.0", "inputs": { ...normalizados... }
  },
  "comparative": [ { "model": "WHO_LAB", "riskPct": 5.0, "category": "low", ... } ],
  "saved": { "id": 42 }
}
```
`category`: `lm|low|borderline|moderate|high|vhigh` según la guía de cada modelo.
Errores: `400` esquema; `422` fuera de rango clínico (p. ej. PCE exige CT 130-320 mg/dL).

### `GET /api/risk/history?limit=50` 🔒
→ `200 { "assessments": [ { id, model, riskPct, category, inputs, engineVersion, createdAt } ] }`

### `GET /api/risk/models` 🔒
Metadatos de modelos (edades válidas y requerimientos) para clientes.

---

## Alertas y contenido

### `GET /api/alerts` 🔒
Genera alertas server-side cruzando perfil + mediciones + cálculos. Niveles
`info|warn|danger`; cada alerta incluye `code`, `text` y `source` (guía citada).
```json
{ "alerts": [
  { "level": "warn", "code": "BP_HIGH", "text": "Tu última PAS fue 152 mmHg...",
    "source": "ESC 2024: hipertensión >=140/90 consulta; >=135/85 domicilio" }
], "generatedAt": "2026-11-25T12:00:00Z" }
```
Códigos: `BP_CRISIS` (≥180/110), `BP_HIGH`, `BP_ELEVATED`, `BP_STALE`, `LDL_ABOVE_GOAL`
(meta 55/70/100 según perfil), `LIP_STALE`, `A1C_HIGH`, `A1C_STALE`, `W_STALE`,
`RISK_NONE`, `RISK_STALE`, `SECONDARY_GOALS`, `REHAB`, `BP_NONE`.

### `GET /api/education?full=0|1`
Público. `full=1` incluye el artículo completo de cada tema.
→ `200 { "topics": [ { id, icon, title, desc, mins, article? } ] }`

### `GET /api/meta/who-countries`
Público. Países y su región OMS (para selects del cliente).
→ `200 { "countries": { "MEX": "México", ... }, "countryRegion": { "MEX": "central_latin_america", ... } }`

---

## Ejemplos rápidos

```bash
# registrar y obtener token
TOKEN=$(curl -s localhost:3000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"username":"demo","displayName":"Demo","password":"clave-segura"}' | jq -r .token)

# calcular SCORE2 (vector del paper: mujer 50 fumadora low = 4,2%)
curl -s localhost:3000/api/risk/compute -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"model":"score2","age":50,"sex":"F","sbp":140,"smoker":true,"region":"low","totalChol":5.5,"hdlChol":1.3}'
```

---

## Privacidad y consentimiento (v1.1.0)

### `GET /api/consent/status`
Privado. Estado del consentimiento + texto y hash SHA-256 del documento vigente.
```json
{ "consent": { "version": "1.0", "grantedAt": "..." }, "text": "...", "textSha": "<sha256>", "version": "1.0" }
```

### `POST /api/consent`
Privado. Otorga consentimiento (body: `{"accepted": true}`). Revoca cualquier anterior (uno vigente). `201`.

### `DELETE /api/consent`
Privado. **Retira** el consentimiento vigente; queda en historial y auditoría. `404` si no hay vigente.

### `GET /api/consent/history`
Privado. Historial completo de consentimientos otorgados/retirados.

## Cuenta y auditoría (v1.1.0)

### `GET /api/account/exports`
Privado. Exportaciones registradas (kind, hash SHA-256 del archivo, registros, fecha).

### `GET /api/account/audit`
Privado. Pista de auditoría de acciones sobre tus datos (consent.grant/revoke, export.*, account.delete).

### `DELETE /api/account`
Privado. **Elimina la cuenta** con todas sus mediciones, cálculos y sesiones.
Body: `{"password": "...", "confirm": "ELIMINAR"}` (confirmación literal). `401` contraseña incorrecta, `400` sin confirmación.

## Exportación de datos (v1.1.0)

### `GET /api/export/data.csv`
Privado. CSV UTF-8 (BOM) con bitácora y cálculos. Cabecera `X-Export-Hash`: SHA-256 del archivo; queda en `export_log`.

### `GET /api/export/report.pdf`
Privado. Informe PDF trazable: perfil, último cálculo con interpretación y limitaciones,
historial con comparación temporal, mediciones y bloque de trazabilidad (SHA-256 + versión de motor).
Cabecera `X-Export-Hash`; registro en `export_log`.
