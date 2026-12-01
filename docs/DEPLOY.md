# Despliegue en la nube: Render + Neon

Guía paso a paso para poner el stack completo de CardioRisk en producción
 gestionada: la aplicación en [Render](https://render.com) (contenedor Docker) y
la base de datos en [Neon](https://neon.com) (PostgreSQL serverless). Con los
planes free no se necesita tarjeta y el despliegue lleva unos 10 minutos.

```
   git push a main ──▶ GitHub Actions (CI: 56 verificaciones)
                    └─▶ Render: build del Dockerfile + deploy automático
                              │
                              │  REST/JSON (la SPA la sirve el propio backend)
                              ▼
                     ┌──────────────────┐   TLS (sslmode=require)
                     │  Render web svc  │ ────────────────────────▶ Neon PostgreSQL
                     │  Docker, sin root│ ◀──────────────────────── (host -pooler)
                     └──────────────────┘   pool pg max 5, migraciones al arrancar
```

Por qué esta combinación:

- El **Postgres free de Render caduca a los 30 días** (14 de gracia) y no tiene
  backups; **Neon free no caduca** y aguanta el proyecto indefinidamente.
- Neon escala a cero: no consume cómputo cuando nadie usa la app.
- La app ya está preparada: migraciones automáticas al arrancar, health check
  en `/api/health`, `DATABASE_URL` con semántica TLS correcta y apagado
  elegante ante SIGTERM (así hacen los deploys de Render sin cortar peticiones).

---

## 1. Crear la base de datos en Neon

1. Crea una cuenta gratis en <https://neon.com> (GitHub/Google o email; sin tarjeta).

2. **Create project**:
   - Name: `cardiorisk`
   - Postgres version: la que ofrezca por defecto (16+)
   - Region: elige la **más cercana al servicio de Render** para minimizar la
     latencia. Parejas recomendadas:
     | Proyecto Neon (AWS) | Region de Render (`render.yaml`) |
     |---|---|
     | `us-west-2` (Oregon) | `oregon` |
     | `eu-central-1` (Frankfurt) | `frankfurt` |

3. En el dashboard del proyecto, abre **Connection Details** y copia la cadena
   **Pooled connection** (no la "Direct"):

   ```
   postgresql://usuario:password@ep-xxxxxx-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require
   ```

   La diferencia es el sufijo **`-pooler`** en el host: pasa por el PgBouncer
   integrado de Neon, que multiplexa las conexiones de nuestro pool (`pg`,
   máx. `PGPOOL_MAX=5`) hacia el compute. Neon free admite hasta 10.000
   conexiones pooled por compute; con el host directo el límite es mucho menor
   y te quedarías sin slots al despertar.

4. Guarda la cadena para el paso 2. **No la subas nunca al repositorio**:
   vive únicamente como variable de entorno en Render.

> Opcional: en Neon puedes proteger la rama `main` (Protected branching) y crear
> ramas de staging para probar migraciones con datos copiados.

## 2. Desplegar la app en Render (Blueprint)

El repositorio incluye `render.yaml`, el Blueprint que declara el servicio:

1. Cuenta gratis en <https://render.com> (con GitHub OAuth, para ver el repo).

2. Dashboard → **New** → **Blueprint** → selecciona `psiquikam/cardiorisk`.

3. Render lee el `render.yaml` y crea el servicio `cardiorisk` (Docker, plan
   free, health check `/api/health`). Solo pedirá **un valor**:

   | Variable | Qué pegar |
   |---|---|
   | `DATABASE_URL` | la cadena **pooled** de Neon copiada en el paso 1 |

   `JWT_SECRET` no se pide: Render lo genera solo (`generateValue: true`).

4. **Apply**. El primer build tarda 2–4 minutos (npm install dentro de la
   imagen multi-stage). Al arrancar, el servidor aplica las migraciones
   versionadas (verás en los logs `[db] migracion aplicada: 001_...`).

5. La app queda en `https://cardiorisk-xxxx.onrender.com` (el nombre depende
   del subdominio libre que toque).

## 3. Verificación post-despliegue

```bash
curl https://TU-APP.onrender.com/api/health
# {"status":"ok","db":"up","dbLatencyMs":2,"uptime":42,"version":"1.2.0"}
```

Después, en la propia web:

1. Registra un usuario (crea fila en `users` y `sessions`).
2. Completa el perfil y calcula un riesgo (SCORE2, OMS…).
3. Abre Neon → **Tables**: verás `users`, `profiles`, `measurements`,
   `risk_assessments`, `sessions`, `consents`, `export_log`, `audit_log` y
   `schema_migrations` con las 2 migraciones aplicadas.

Si algo falla, Render → tu servicio → **Events/Logs** muestra el logging JSON
del servidor (con `reqId` para trazas) y **Shell** no está disponible en free.

## 4. Variables de entorno en producción

| Variable | Valor en Render | Quién la pone |
|---|---|---|
| `NODE_ENV` | `production` | `render.yaml` |
| `PORT` | `10000` (Render lo inyecta; la app lo lee) | Render |
| `JWT_SECRET` | aleatorio de 32+ caracteres | `render.yaml` (`generateValue`) |
| `DATABASE_URL` | cadena pooled de Neon | tú, al aplicar el blueprint |
| `PGSSLMODE` | `require` | `render.yaml` |
| `PGPOOL_MAX` | `5` | `render.yaml` |
| `PGCONN_TIMEOUT_MS` | `10000` | `render.yaml` |
| `CORS_ORIGIN` | vacío (mismo origen) | solo si separas el frontend |

Notas técnicas importantes:

- **TLS hacia Neon**: `DATABASE_URL` llega con `?sslmode=require`. Desde
  node-pg 8.11 ese parámetro se trata como `verify-full` y falla con los
  certificados gestionados (issue [brianc/node-postgres#2375](https://github.com/brianc/node-postgres/issues/2375)). El servidor lo
  normaliza: retira `sslmode` de la cadena y activa el TLS en código con la
  semántica libpq de `require` (cifrar sin validar la CA). Si algún día quieres
  validación estricta, pon `sslmode=verify-full` en la cadena y Node validará
  contra su almacén de confianza.
- **`PGSSLMODE=require`** es el cinturón de seguridad: cifra aunque pegues una
  cadena sin `sslmode`.
- **Rotar `JWT_SECRET`** invalida todas las sesiones abiertas (logout global).
  Render → Environment → editar → Save & Deploy.

## 5. Costes y límites de los planes free

| | Render free (web service) | Neon free (por proyecto) |
|---|---|---|
| Cuota | 750 horas de instancia/mes (workspace) | 100 CU-horas de cómputo/mes |
| Memoria/CPU | 512 MB / 0.1 CPU | compute 0.25 CU (autoscaling) |
| Almacenamiento | filesystem efímero (la app no usa disco) | 1 GB |
| Suspensiones | duerme tras 15 min sin tráfico; despierta en ~1 min | suspende tras 5 min sin actividad; despierta en ~1 s |
| Otras | sin SSH, sin escalado >1 instancia, rollback a los 2 últimos deploys | hasta 10.000 conexiones pooled; restore point limitado |

Consecuencias prácticas:

- El **primer visitante tras un rato de calma** puede esperar ~1 minuto
  (spin-up de Render). El resto de peticiones van a plena velocidad.
- El **primer query tras el auto-sleep de Neon** tarda ~1 s más
  (arranque en frío); `PGCONN_TIMEOUT_MS=10000` da margen de sobra.
- 750 h/mes da para un servicio encendido 24/7 solo si no hay más servicios
  free en el workspace; como el nuestro duerme, normalmente sobra.

## 6. Operación diaria

- **Deploy**: `git push` a `main` → CI (GitHub Actions) valida el motor
  clínico y la API; Render construye y despliega en paralelo. Zero-downtime:
  el contenedor nuevo arranca, aplica migraciones, pasa el health check y solo
  entonces recibe tráfico (el viejo recibe SIGTERM y cierra con elegancia).
- **Rollback**: Render → Deploys → ⋮ → Rollback (a los 2 últimos).
- **Migraciones**: versionadas en `server/db/migrations/` e idempotentes
  (tabla `schema_migrations`). Se aplican al arrancar; con 1 instancia no hay
  carreras. Si algún día escalas a varias instancias, despliega el commit de
  la migración con una sola instancia activa.
- **Backups**: Neon → branch o restore point antes de cambios grandes; la app
  además mantiene `audit_log` seudonimizado y `export_log` con hash SHA-256.
- **Escalar**: Render Starter (~$7/mes) elimina el spin-down y da más RAM;
  Neon Launch cuando te quedes sin CU-horas.

## 7. Problemas frecuentes

| Síntoma | Causa probable | Solución |
|---|---|---|
| `/api/health` → 503 `db:"down"` | `DATABASE_URL` mal pegada | Revisar Environment; debe ser la cadena pooled completa con usuario, contraseña y `neondb` |
| `self-signed certificate` en logs | node-pg ≥8.11 con `sslmode=require` sin normalizar | Ya resuelto por el servidor; asegúrate de desplegar v1.2.0+ |
| `too many connections` | cadena **directa** (sin `-pooler`) o `PGPOOL_MAX` alto | Usar el host con `-pooler` y `PGPOOL_MAX=5` |
| `password authentication failed` | cadena copiada incompleta (caracteres `%` o especiales) | Recopiar desde Neon → Connection Details |
| Deploy se queda «in progress» y muere | `JWT_SECRET` inválido en producción | Dejar `generateValue: true`; si es manual, 32+ caracteres |
| Primer arranque tras idle tarda | spin-down free / cold start Neon | Es esperado; Starter lo elimina |
| Latencia alta constante | Render y Neon en continentes distintos | Mover el proyecto Neon a la región pareja (tabla del paso 1) |

## 8. Alternativa: despliegue manual (sin Blueprint)

Si prefieres clicar a mano: Render → **New** → **Web Service** → repo
`psiquikam/cardiorisk` → **Runtime: Docker** → plan Free → añade las variables
de la tabla del punto 4 (generando `JWT_SECRET` con `openssl rand -hex 32`) →
**Deploy Web Service**. El resultado es idéntico al Blueprint.

## 9. De demo a producción

- [ ] Render **Starter** (sin spin-down, 1 GB RAM…)
- [ ] Dominio propio (Render → Settings → Custom Domains; TLS gestionado)
- [ ] Neon **Launch** + alertas de consumo
- [ ] Revisar `rate-limit` y `CORS_ORIGIN` según tráfico real
- [ ] Monitorización: log stream de Render hacia tu herramienta habitual
- [ ] Restauración probada al menos una vez (branch → restore de Neon)

## 10. Referencias

- Render — Deploy for Free: <https://render.com/docs/free>
- Render — Blueprint YAML: <https://render.com/docs/blueprint-spec>
- Render — Default environment variables (`PORT`): <https://render.com/docs/environment-variables>
- Neon — Precios y límites del plan Free: <https://neon.com/pricing>
- node-postgres — SSL y `sslmode` (issue #2375): <https://github.com/brianc/node-postgres/issues/2375>
