# FASE 6.3.7E.4.6 — Transición a integración privada en Render

**Fecha:** 2026-12-09  
**Tipo:** Solo planificación y revisión estática (cero aprovisionamiento).  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD:** `ce78b797970aedd85980c1366f9e29a11d094631`

---

## 0. Recepción del prompt

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto (abandono externo / allowlist) | Recibido |
| 2 | Nueva estrategia (2 Web Free + red privada) | Recibido |
| 3 | Seguridad y aislamiento | Recibido |
| 4 | Entregables del plan | Recibido / este documento |
| 5 | Restricciones (solo plan; sin crear/conectar) | Recibido / respetado |

---

## 1. Contexto y decisión

| Ítem | Valor |
|------|--------|
| Redis IT | `drinkquest-redis-integration-test` · `red-dcc7blei0phs738lpip0` · Ohio · Free · auth interna **habilitada** |
| Evidencia | `MIN_DIAG_LIVE=PASS`; R1–R3 PASS; R4 corregida offline; R5–R8 pendientes |
| Bloqueo | IP pública dinámica Windows → rechazos allowlist (p. ej. run_id=`aaf0d7fc`) |
| Decisión | **Abandonar** ejecución Redis IT externa desde Windows |
| Sustituto | Harness / API IT **dentro de Render Ohio** vía **URL interna** Redis/PG |

**No se debilitará** el guard TLS externo (`rediss://` + SNI + `ohio-keyvalue.render.com`) ya existente; se añadirá un **modo privado** paralelo.

---

## 2. Arquitectura propuesta

```
                    PRODUCCIÓN (intocable)
                    drinkquest-api + PG/Redis/R2 prod
                              ✕ sin rutas cruzadas

┌─────────────────────────────────────────────────────────────┐
│  Workspace Render · Región Ohio · red privada compartida*   │
│  *Compartir workspace/región ≠ aislamiento vs prod (ver §5) │
│                                                             │
│  ┌──────────────────────┐   ┌──────────────────────┐        │
│  │ Web Free             │   │ Web Free             │        │
│  │ drinkquest-api-      │   │ drinkquest-api-      │        │
│  │ integration-test-01  │   │ integration-test-02  │        │
│  │ (público HTTPS)      │   │ (público HTTPS)      │        │
│  └──────────┬───────────┘   └──────────┬───────────┘        │
│             │                          │                    │
│             │  Internal Redis URL      │                    │
│             │  redis://…@red-dcc7…     │                    │
│             └────────────┬─────────────┘                    │
│                          ▼                                  │
│             Key Value IT (existente)                        │
│             red-dcc7blei0phs738lpip0                        │
│                          │                                  │
│             Internal PG URL                                 │
│                          ▼                                  │
│             PostgreSQL IT (existente)                       │
│             drinkquest_integration_test                     │
└─────────────────────────────────────────────────────────────┘

E.4  harness Node R1–R8  →  Redis IT interno (desde shell one-off / start script IT)
E.5  HTTP/WS entre 01↔02 →  URLs **públicas** HTTPS (limitación Free; ver §2.1)
E.6  E2E multi-instancia  →  mismo par 01/02 + Redis/PG IT
```

### 2.1 Restricción crítica Free (Render)

Según documentación Render Private Network:

- Los **Web Free pueden enviar** tráfico a la red privada (p. ej. a Redis/PG internos).
- Los **Web Free no pueden recibir** tráfico privado de otros servicios.

**Implicación E.5/E.6:** la integración HTTP/WS entre `…-01` y `…-02` **no** puede basarse en hostname privado. Debe usar:

- `https://drinkquest-api-integration-test-01.onrender.com` ↔  
- `https://drinkquest-api-integration-test-02.onrender.com`

(nombres públicos exactos a confirmar al crear servicios).

Redis/PG IT sí se consumen por **URL interna**.

### 2.2 Roles de cada Web IT

| Servicio | Rol principal |
|----------|----------------|
| `drinkquest-api-integration-test-01` | Instancia A; host preferente del harness R1–R8 (one-off / job de arranque controlado) |
| `drinkquest-api-integration-test-02` | Instancia B; pareja HTTP/WS y pub/sub (E.5/E.6) |

Ambos: mismo commit IT, mismas variables de aislamiento, `INSTANCE_ID` distinto (`it-01` / `it-02`).

---

## 3. Configuración exacta propuesta (ambos servicios)

> **No crear todavía.** Valores exactos a fijar en dashboard en la fase de aprovisionamiento autorizada.

| Campo | `…-test-01` | `…-test-02` |
|-------|-------------|-------------|
| Tipo | Web Service | Web Service |
| Nombre | `drinkquest-api-integration-test-01` | `drinkquest-api-integration-test-02` |
| Región | **Ohio** | **Ohio** |
| Plan | **Free** | **Free** |
| Runtime | Node | Node |
| Root Directory | `backend` | `backend` |
| Branch | rama IT exclusiva (ver §7) | misma |
| Auto-Deploy | **No** (deploy manual / commit IT) | **No** |
| Health Check | `/api/v1/health` | `/api/v1/health` |
| Instance count | 1 | 1 |

### 3.1 Build / Start (IT — no copiar prod a ciegas)

| Comando | Propuesta IT | Nota |
|---------|--------------|------|
| **Build** | `npm ci && npm run migrate:check && npx prisma generate && npm run build` | **Sin** `build:seed` obligatorio si seed está deshabilitado |
| **Start** | Ver §3.2 | **No** usar `npm run render:start` de prod sin gates IT |

`render:start` / `scripts/render-bootstrap.mjs` (prod) ejecuta: preflight medallas → **`prisma migrate deploy`** → postcheck → **seed** → API. En IT eso es **peligroso** (seed, side effects, presión sobre 6 PENDING).

### 3.2 Start IT propuesto (agrupado)

Un único start command IT (cuando se autorice tooling):

```text
node tools/fase6-3-7e4-6-it-render-start.mjs
```

Comportamiento planificado (implementación **futura**, no en este prompt):

1. Guard `DRINKQUEST_IT_ENV=1` + identidad PG/Redis IT.  
2. **Prohibido** seed / catalog sync / bootstrap repair SaaS.  
3. Migraciones: solo si `DRINKQUEST_IT_MIGRATE_ON_BOOT=1` **y** autorización explícita (default **off** tras E.2 ya migrado).  
4. Arrancar API con workers comerciales **off** (ver §5).  
5. Opcional one-shot: harness Redis R1–R8 si `DRINKQUEST_IT_RUN_REDIS_HARNESS=1` (solo en 01, una vez).

Hasta existir ese script: documentar start mínimo `node dist/main.js` **solo** con env de aislamiento completo (§4–§5).

---

## 4. Variables requeridas (sin secretos)

### 4.1 Identidad y aislamiento (obligatorias)

| Variable | Propósito | Notas |
|----------|-----------|--------|
| `DRINKQUEST_IT_ENV` | `1` | Activa modo IT; ausencia → NO_GO en guards IT |
| `DRINKQUEST_IT_INSTANCE_ID` | `it-01` / `it-02` | Distingue réplicas |
| `NODE_ENV` | `production` o `test` | Preferible `production` solo con guards IT estrictos |
| `HOST` | `0.0.0.0` | |
| `PORT` | (Render) | No hardcodear |

### 4.2 PostgreSQL IT (Internal URL)

| Variable | Propósito |
|----------|-----------|
| `DATABASE_URL` | **Internal** URL del PG IT (`drinkquest_integration_test`) |
| `DRINKQUEST_IT_PG_HOST_PIN` | Hostname interno exacto confirmado en Connect |
| `DRINKQUEST_IT_PG_DB_PIN` | `drinkquest_integration_test` |

Formato esperado (patrón Render): `postgresql://…@dpg-…-a:5432/drinkquest_integration_test` (SSL según Connect interno).  
**Prohibido:** host externo Ohio de laptop, DB `drinkquest` / `drinkquest-db` prod.

### 4.3 Redis IT (Internal URL)

| Variable | Propósito |
|----------|-----------|
| `REDIS_URL` **o** `DRINKQUEST_REDIS_IT_URL` | Solo URL **interna** IT |
| `DRINKQUEST_IT_REDIS_MODE` | `private` |
| `DRINKQUEST_IT_REDIS_HOST_PIN` | `red-dcc7blei0phs738lpip0` |
| `DRINKQUEST_IT_REDIS_SERVICE_ID` | `red-dcc7blei0phs738lpip0` |

Formato interno (auth interna habilitada), patrón docs Render:

```text
redis://<user>:<PASSWORD>@red-dcc7blei0phs738lpip0:6379
```

- Protocolo: **`redis://`** (sin TLS en red privada Render).  
- Host: **exactamente** el Service ID (`red-…`), no `ohio-keyvalue.render.com`.  
- Password: obligatorio (auth interna ON).  
- DB: `0`.

**Prohibido en servicios IT:** URL externa `rediss://…@ohio-keyvalue.render.com` (salvo herramienta diagnóstica explícita fuera de este plan).

### 4.4 JWT / app (IT-only)

| Variable | Notas |
|----------|--------|
| `JWT_ACCESS_SECRET` | Secretos **nuevos** IT (no prod) |
| `JWT_REFRESH_SECRET` | Idem |
| `APP_URL` / `API_BASE_URL` | URL pública del propio servicio IT |
| `CORS_ORIGINS` | Solo orígenes IT / QA |

### 4.5 Deshabilitar side effects (obligatorio)

| Variable | Valor IT | Efecto |
|----------|----------|--------|
| `SKIP_DB_SEED` | `1` | Sin seed en bootstrap |
| `DRINKQUEST_IT_MIGRATE_ON_BOOT` | `0` (default) | Sin migrate silencioso |
| `MAIL_ENABLED` | `false` | Sin Brevo real |
| `SEED_ADMIN_RESET_PASSWORD` | unset | Nunca |
| Flags worker / outbox / catalog | ver §5.2 | Off |

### 4.6 Comerciales — no heredar prod

| Dominio | Política IT |
|---------|-------------|
| Stripe | Solo **Test Mode** keys IT **o** ausentes + features Stripe off |
| R2 / MinIO | Bucket/prefijo **IT** o mocks; **nunca** credenciales prod |
| Firebase FCM | Proyecto/SA **test** o deshabilitado |
| Brevo | Off / key QA; no prod |
| Google Places | Key restringida IT o ausente |

Variables productivas de Stripe/R2/Firebase/Brevo: **no copiar** desde `drinkquest-api`.

### 4.7 Autorización harness (cuando se ejecute en cloud)

| Variable | Uso |
|----------|-----|
| `DRINKQUEST_IT_REDIS_TEST_AUTHORIZED` | `1` solo durante corrida R1–R8 |
| `DRINKQUEST_IT_HTTP_E2E_AUTHORIZED` | Futuro E.5/E.6 |

---

## 5. Seguridad: guards privados + aislamiento

### 5.1 Guard Redis — modo `private` (nuevo; no reemplaza externo)

| Regla | Externo (existente, preservar) | Privado (nuevo) |
|-------|--------------------------------|-----------------|
| Protocolo | Solo `rediss://` | Solo `redis://` |
| Host | `ohio-keyvalue.render.com` | `red-dcc7blei0phs738lpip0` |
| Identidad | username = Service ID | host **y/o** user = Service ID pinneado |
| TLS | `rejectUnauthorized=true` + SNI | **N/A** (red privada); no exigir `rediss` |
| Password | Obligatorio | Obligatorio (auth interna ON) |
| DB | 0 | 0 |
| Anti-prod | Rechazar hosts prod / `default` ambiguo en externo | Rechazar host externo regional, URLs prod, DB≠0 |

El harness E.4.3 actual **pinnea solo externo**; la adaptación (§8) debe bifurcar por `DRINKQUEST_IT_REDIS_MODE=private|external` sin debilitar el camino externo.

### 5.2 Guard PostgreSQL IT

| Regla | Valor |
|-------|--------|
| DB name | Exacto `drinkquest_integration_test` |
| Host | Pin interno `dpg-…` confirmado (no host prod) |
| SSL | Conforme Connect interno Render |
| Auth | Obligatorio |
| Jobs PENDING=6 | **PRESERVE** — no worker de `storage_deletion`, no cleanup outbox |

### 5.3 Bloqueo de workers / side effects

Inventario a **desactivar** en IT (por env y/o start IT; implementación futura):

| Capacidad | Riesgo | Mitigación planificada |
|-----------|--------|------------------------|
| Seed (`SKIP_DB_SEED` / no bootstrap seed) | Contamina PG IT | Off |
| Catalog sync | Escrituras masivas | No cron / no script en start |
| Storage deletion / outbox poller | Consume 6 PENDING | Off / no `onModuleInit` poller |
| Notificaciones FCM/mail | Efectos externos | `MAIL_ENABLED=false`; FCM off |
| Stripe webhooks live | Cobros | Solo test o ausente |
| Admin password reset seed | Credencial accidental | Unset |
| Endpoints de diagnóstico | Exfiltración | Auth + flag + no exponer sin `DRINKQUEST_IT_*_AUTHORIZED` |

### 5.4 Workspace compartido ≠ aislamiento de red

Servicios IT y prod en el **mismo workspace/región** pueden alcanzar datastores internos si conocen URLs/credenciales.

**Controles obligatorios:**

1. Secretos IT ≠ prod.  
2. Guards de nombre/host/DB en runtime y harness.  
3. Sin variables prod en servicios IT.  
4. Auto-deploy off; rama IT distinta.  
5. Preferir no enlazar blueprint prod↔IT.

### 5.5 Endpoints de diagnóstico

Cualquier ruta tipo `/api/v1/it/...` o shell remoto:

- Requiere autenticación (JWT admin IT o token one-shot).  
- Requiere flag env de autorización.  
- Default: **no desplegar** rutas de diagnóstico en el binario productivo; preferir **one-off** `node tools/…` vía SSH/shell Render o start condicional.

---

## 6. Costos y limitaciones Free

| Recurso | Plan | Costo adicional estimado | Límites relevantes |
|---------|------|---------------------------|--------------------|
| Web IT-01 | Free | $0 | Cold start; spin-down; 750 h/mes **compartidas** entre Free del workspace |
| Web IT-02 | Free | $0 | Idem; **no recibe** private network |
| Redis IT | Free (ya) | $0 | 25 MB; conexiones limitadas; noeviction |
| PG IT | (existente) | según instancia actual | Expiración histórica documentada (revalidar antes de E.5) |

**Efectos prácticos:**

- Timeouts de harness/E2E deben tolerar cold start (60–120 s).  
- Dos Web Free compiten por cuota de horas.  
- Memoria Free: evitar seed + harness + Nest simultáneos pesados; R1–R8 one-shot luego API, o solo harness en job corto.  
- Pub/sub y throttle: OK vía Redis interno; HTTP peer: solo HTTPS público.

---

## 7. Estrategia Git y commits exclusivos IT

| Regla | Detalle |
|-------|---------|
| Rama | `feature/backend-it-private-cloud` (o similar) **desde** HEAD hardening; **no** merge a `main`/prod sin GO |
| Commits | Solo tooling/docs/guards IT; **cero** cambios de comportamiento prod sin autorización |
| Deploy | Auto-Deploy **desactivado**; deploy manual de commit IT pinneado |
| Secretos | Solo en Render Dashboard IT; nunca en git |
| Prod | `drinkquest-api` sigue en su rama/pipeline; sin apuntar a Redis/PG IT |

Agrupación de commits sugerida (futuro):

1. Docs + plan E.4.6 (este archivo).  
2. Guards Redis/PG modo `private` + adaptación harness.  
3. Start IT + flags anti-seed/anti-worker.  
4. (Opcional) smokes E.5 HTTP entre 01/02.

**Este prompt: sin commit.**

---

## 8. Adaptación del harness (privada)

### 8.1 Cambios de diseño (futuros)

| Área | Hoy (externo Windows) | Mañana (privado Render) |
|------|----------------------|-------------------------|
| Entrada URL | Portapapeles PowerShell | Env `DRINKQUEST_REDIS_IT_URL` / `REDIS_URL` ya inyectada |
| Host pin | `ohio-keyvalue.render.com` | `red-dcc7blei0phs738lpip0` |
| Protocolo | `rediss://` + TLS/SNI | `redis://` + auth; **sin** TLS |
| Runner | `.ps1` local | `node tools/…-harness.mjs --live` en servicio 01 |
| Workers R8 | spawn local | spawn en mismo contenedor (2 PIDs) — válido para R8 |
| Authz | `DRINKQUEST_IT_REDIS_TEST_AUTHORIZED` | Igual |

### 8.2 Qué no cambiar

- Semántica R4 productiva (E.4.3d).  
- Namespace `dq:e4it:` + cleanup solo claves propias.  
- `enableOfflineQueue=false`, lazyConnect + ready.  
- Guard externo intacto para cualquier uso futuro fuera de Render.

### 8.3 Ejecución R1–R8 en cloud (secuencia)

1. Deploy IT-01/02 con env private.  
2. Verificar health públicos.  
3. En IT-01: one-shot harness (Shell/SSH o flag de start).  
4. Completar R5–R8.  
5. Cleanup claves propias; no FLUSH.

---

## 9. Inventario de protecciones y efectos secundarios

| Protección | Efecto secundario / riesgo residual |
|------------|-------------------------------------|
| Abandonar externo | Pierde depuración Redis desde laptop sin VPN/allowlist |
| Free no recibe private HTTP | E.5 obligado a HTTPS público (latencia/cold start) |
| Skip seed | Datos IT solo los ya existentes + fixtures E.3 |
| Workers off | 6 PENDING permanecen; E.7–E.8 necesarios para outbox real |
| Migrate off por defecto | Drift si alguien mergea migs sin corrida autorizada |
| Dos Free | Agotamiento horas / spin-down a mitad de E2E |
| Mismo workspace | Error humano puede pegar URL prod en IT → mitigar con guards |
| Harness en Web Free | Memoria/CPU compartida con Nest si coexisten |

---

## 10. Secuencia conjunta E.4 / E.5 / E.6 (agrupada)

Evitar microfases: **tres bloques** operativos.

### Bloque A — Cerrar Redis componentes (E.4 restante)

| Paso | Acción | Depende |
|------|--------|---------|
| A1 | Aprovisionar Web IT-01/02 + env private (autorizado) | Plan E.4.6 GO |
| A2 | Guards private Redis/PG + harness adaptado (tooling) | A1 |
| A3 | Ejecutar R1–R8 **completos** desde IT-01 (interno) | A2 |
| A4 | Acta residual claves + PASS R1–R8 | A3 |

### Bloque B — Integración HTTP/WS multi-instancia (E.5)

| Paso | Acción |
|------|--------|
| B1 | Health + auth smoke en 01 y 02 (HTTPS público) |
| B2 | Throttle/presence/denylist visibles cross-instance vía Redis IT |
| B3 | Pub/sub force-disconnect entre procesos Nest 01↔02 |

### Bloque C — E2E cloud (E.6)

| Paso | Acción |
|------|--------|
| C1 | Escenarios cuenta/API contra par IT (sin jobs PENDING) |
| C2 | Criterios de cierre E + decisión de workers outbox (E.7+) |

**Fuera de alcance inmediato:** contratar paid private receive, FLUSH, procesar PENDING, tocar prod.

---

## 11. Criterios GO / NO_GO

### GO — aprovisionar Web IT-01/02 (siguiente fase autorizada)

- Plan E.4.6 revisado y aceptado.  
- Redis IT Service ID `red-dcc7blei0phs738lpip0` + auth interna confirmados.  
- PG IT vivo (`drinkquest_integration_test`) revalidado (fecha expiración).  
- Compromiso: secretos IT nuevos; sin copiar Stripe/R2/Firebase/Brevo prod.  
- Compromiso: seed/workers off; PRESERVE 6 PENDING.  
- Aceptación de límite Free (HTTPS público entre 01↔02; cold starts).

### GO — ejecutar R1–R8 en cloud

- Ambos (o al menos 01) healthy.  
- Guard private PASS (host `red-…`, `redis://`, password, DB 0).  
- `DRINKQUEST_IT_REDIS_TEST_AUTHORIZED=1` solo en la corrida.  
- Harness adaptado offline PASS.

### NO_GO

- Crear servicios / conectar / migrar / seed **en este prompt**.  
- Usar URL externa Redis + allowlist Windows como plan principal.  
- Debilitar guard TLS externo.  
- Heredar credenciales productivas.  
- Encender poller outbox / procesar PENDING.  
- Exponer diagnóstico público sin auth.  
- Asumir aislamiento solo por “mismo Ohio”.  
- FLUSHDB/FLUSHALL.  
- Commit/push/deploy no autorizado.

---

## 12. Restricciones respetadas (E.4.6)

Sin crear servicios · sin conectar Redis/PG · sin migraciones/backfill · sin código productivo modificado · sin backend local · sin procesar PENDING · sin alterar Render/prod · sin contratar · sin secretos en texto · sin commit/merge/push/deploy.

---

## 13. Referencias internas

- `docs/FASE6_3_7E1_CLOUD_INTEGRATION_ENVIRONMENT_PLAN.md`  
- `docs/FASE6_3_7E4_1_DISTRIBUTED_REDIS_INTEGRATION_PLAN.md`  
- `docs/FASE6_3_7E4_3_REDIS_IT_TEST_PREPARATION.md` (E.4.3a–d)  
- `scripts/render-bootstrap.mjs` (side effects prod a **no** reutilizar crudos en IT)  
- Render docs: Private Network; Key Value internal `redis://red-…:6379` (+ auth si enabled)
