# FASE 6.3.7E.4.7 — Implementación entorno Cloud IT

**Fecha:** 2026-12-09  
**Tipo:** Tooling + validación **offline** (sin crear servicios ni conectar).  
**HEAD:** `ce78b797970aedd85980c1366f9e29a11d094631`  
**Plan base:** `docs/FASE6_3_7E4_6_PRIVATE_CLOUD_INTEGRATION_PLAN.md`

---

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto / plan E.4.6 | Recibido |
| 2 | Implementación Cloud IT | Recibido / ejecutado (tooling) |
| 3 | Seguridad y efectos secundarios | Recibido / documentado |
| 4 | Validaciones + acta | Recibido / este documento |
| 5 | Restricciones offline | Respetado |

---

## 1. Resumen de implementación

| Capacidad | Estado |
|-----------|--------|
| Guard Redis **private** (`redis://` + host `red-…`) | Implementado |
| Guard Redis **external** TLS (preservado) | Intact |
| Guard PostgreSQL IT | Implementado |
| Arranque IT ≠ `render:start` | `tools/fase6-3-7e4-7-it-render-start.mjs` |
| Runner Linux/Render | `tools/fase6-3-7e4-7-run-redis-it-cloud.sh` |
| R1–R8 bajo auth + run-id único (no cada reinicio) | Marker `/tmp/dq-it-redis-harness-done-<RUN_ID>` |
| Dos instancias `it-01` / `it-02` | Contrato env |
| Offline suite E.4.7 | `tools/fase6-3-7e4-7-cloud-it-offline.mjs` |

---

## 2. Configuración exacta Render (pendiente de crear)

### 2.1 Común a ambos Web Services

| Campo | Valor |
|-------|--------|
| Repository | Mismo repo GitHub del backend DrinkQuest |
| Branch | `feature/backend-security-hardening` **o** rama IT dedicada pinneada al commit autorizado (Auto-Deploy **off**) |
| Root Directory | `backend` |
| Region | **Ohio** |
| Plan | **Free** |
| Runtime | Node |
| Auto-Deploy | **No** |
| Health Check Path | `/api/v1/health` |
| Build Command | `npm ci && npm run migrate:check && npx prisma generate && npm run build` |
| Start Command | `node tools/fase6-3-7e4-7-it-render-start.mjs` |

> **No** usar `npm run render:start` (seed + migrate + catalog).

### 2.2 Servicio `drinkquest-api-integration-test-01`

| Campo | Valor |
|-------|--------|
| Name | `drinkquest-api-integration-test-01` |
| `DRINKQUEST_IT_INSTANCE_ID` | `it-01` |
| Rol | API + (opcional) harness R1–R8 |

### 2.3 Servicio `drinkquest-api-integration-test-02`

| Campo | Valor |
|-------|--------|
| Name | `drinkquest-api-integration-test-02` |
| `DRINKQUEST_IT_INSTANCE_ID` | `it-02` |
| Rol | API pareja HTTP/WS (E.5/E.6); **nunca** ejecuta harness Redis |

### 2.4 Variables de entorno (ambos; sin secretos)

**Obligatorias**

| Variable | it-01 | it-02 |
|----------|-------|-------|
| `DRINKQUEST_IT_ENV` | `1` | `1` |
| `DRINKQUEST_IT_INSTANCE_ID` | `it-01` | `it-02` |
| `NODE_ENV` | `production` | `production` |
| `HOST` | `0.0.0.0` | `0.0.0.0` |
| `DATABASE_URL` | Internal PG IT | **misma** |
| `DRINKQUEST_IT_PG_HOST_PIN` | hostname interno `dpg-…` exacto | igual |
| `DRINKQUEST_IT_PG_DB_PIN` | `drinkquest_integration_test` | igual |
| `REDIS_URL` | Internal Redis IT `redis://…@red-dcc7blei0phs738lpip0:6379` | **misma** |
| `DRINKQUEST_IT_REDIS_MODE` | `private` | `private` |
| `DRINKQUEST_IT_REDIS_HOST_PIN` | `red-dcc7blei0phs738lpip0` | igual |
| `DRINKQUEST_IT_REDIS_SERVICE_ID` | `red-dcc7blei0phs738lpip0` | igual |
| `JWT_ACCESS_SECRET` | secreto IT **nuevo** | **mismo** valor |
| `JWT_REFRESH_SECRET` | secreto IT **nuevo** | **mismo** valor |
| `APP_URL` | URL pública 01 | URL pública 02 |
| `API_BASE_URL` | `…/api/v1` del 01 | del 02 |
| `CORS_ORIGINS` | orígenes IT | orígenes IT |
| `SKIP_DB_SEED` | `1` | `1` |
| `SKIP_CATALOG_SYNC` | `1` | `1` |
| `DRINKQUEST_IT_MIGRATE_ON_BOOT` | `0` | `0` |
| `MAIL_ENABLED` | `false` | `false` |
| `DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER` | `1` | `1` |

**Prohibido:** `sk_live_*`, credenciales R2/Firebase/Brevo prod, `SEED_ADMIN_RESET_PASSWORD`, `RENDER_BOOTSTRAP_REPAIR_SAAS=1`.

**Harness (solo cuando se autorice una corrida; preferible solo en 01)**

| Variable | Valor |
|----------|--------|
| `DRINKQUEST_IT_RUN_REDIS_HARNESS` | `1` solo durante la corrida |
| `DRINKQUEST_IT_REDIS_TEST_AUTHORIZED` | `1` solo durante la corrida |
| `DRINKQUEST_IT_REDIS_HARNESS_RUN_ID` | token único (p. ej. UUID); reinicio **no** repite si marker existe |
| `DRINKQUEST_IT_REDIS_HARNESS_TIMEOUT_MS` | `120000` (opcional) |

Tras PASS: poner `DRINKQUEST_IT_RUN_REDIS_HARNESS=0` (o quitar) y/o cambiar `RUN_ID` solo para una nueva corrida.

---

## 3. Procedimiento de ejecución R1–R8 (cloud)

1. Crear/configurar servicios según §2 (**fase autorizada**; no en este prompt).  
2. Deploy manual del commit con tooling E.4.7.  
3. Verificar `/api/v1/health` en 01 y 02.  
4. En **solo it-01**, setear temporalmente:
   - `DRINKQUEST_IT_RUN_REDIS_HARNESS=1`
   - `DRINKQUEST_IT_REDIS_TEST_AUTHORIZED=1`
   - `DRINKQUEST_IT_REDIS_HARNESS_RUN_ID=<uuid-nuevo>`
5. **Manual Deploy** de it-01 (un reinicio).  
6. Logs: `harness_R1_R8=PASS` / `RUN_REDIS_R1_R8=PASS`.  
7. Quitar flags de harness; redeploy.  
8. Alternativa sin redeploy de flags: Shell Render (si disponible)  
   `bash tools/fase6-3-7e4-7-run-redis-it-cloud.sh`  
   con las mismas env de autorización.

No endpoints públicos de diagnóstico. No correr harness en cada cold start sin `RUN_ID` nuevo.

---

## 4. Archivos modificados / creados

| Archivo | Cambio |
|---------|--------|
| `tools/fase6-3-7e4-3-redis-it-identity.mjs` | Modo `private` + `external` |
| `tools/fase6-3-7e4-3-redis-it-connect.mjs` | Cliente sin TLS en private |
| `tools/fase6-3-7e4-3-redis-it-harness.mjs` | `--redis-mode` |
| `tools/fase6-3-7e4-3-redis-worker.mjs` | `--redis-mode` |
| `tools/fase6-3-7e4-7-it-pg-identity.mjs` | **Nuevo** guard PG |
| `tools/fase6-3-7e4-7-it-env-guard.mjs` | **Nuevo** guard entorno IT |
| `tools/fase6-3-7e4-7-it-render-start.mjs` | **Nuevo** start IT |
| `tools/fase6-3-7e4-7-run-redis-it-cloud.sh` | **Nuevo** runner Linux |
| `tools/fase6-3-7e4-7-cloud-it-offline.mjs` | **Nuevo** offline suite |
| `docs/FASE6_3_7E4_7_CLOUD_IT_IMPLEMENTATION.md` | Esta acta |

**Sin cambios** en `src/**` productivos en este prompt.

---

## 5. Autorización requerida — módulo productivo

`StorageDeletionService.onModuleInit` inicia poller cada 15s **sin** leer env.

Para PRESERVE efectivo de los 6 PENDING en Cloud IT hace falta un cambio mínimo del tipo:

```ts
// PROPUESTA (no aplicada):
if (process.env.DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER === '1') return;
```

**Estado:** documentado; **no aplicado**. El start IT exige el flag env y emite `PENDING_AUTH` / NOTE en logs.  
**Solicitud:** autorizar ese cambio puntual en `storage-deletion.service.ts` antes del primer deploy IT con API larga duración.

---

## 6. Validación offline

```powershell
node .\tools\fase6-3-7e4-7-cloud-it-offline.mjs
node .\tools\fase6-3-7e4-3-redis-it-harness.mjs --offline
```

Casos: guards anti-prod, Redis private/external, PG IT, arranque rechaza non-IT, auth harness, marker reinicio, runner presente, harness offline PASS.

TypeScript/Prisma/regresiones Jest: **no re-ejecutados** aquí (sin cambio `src/`); aplicables antes de merge/deploy.

---

## 7. Preparativos agrupados E.4–E.6 (sin pruebas reales)

| Bloque | Preparado en tooling/docs | Ejecución real |
|--------|---------------------------|----------------|
| E.4 Redis R1–R8 private | Sí | Tras crear servicios + auth |
| E.5 HTTP/WS 01↔02 | Env `INSTANCE_ID` + JWT compartido | Posterior |
| E.6 E2E | Mismo par IT | Posterior |

---

## 8. GO / NO_GO

### GO — crear Web IT en Render

- Offline E.4.7 PASS.  
- Plan E.4.6 aceptado.  
- Secretos JWT IT nuevos; Redis/PG internal pins confirmados.  
- Autorización del patch poller **o** aceptación temporal de riesgo PENDING con API up.

### GO — correr R1–R8

- Servicios healthy.  
- Flags harness + `RUN_ID` único en it-01.  
- `redis_mode=private` PASS en logs.

### NO_GO

- Usar `render:start` prod.  
- Copiar secrets prod.  
- Harness en cada restart sin nuevo `RUN_ID`.  
- Endpoints diagnóstico abiertos.  
- Migrar/seed/procesar PENDING.  
- Debilitar guard TLS externo.  
- Commit/push/deploy no autorizado.

---

## 9. Restricciones respetadas

Sin conectar Redis/PG · sin crear servicios Render · sin backend local · sin migrate/backfill · sin modificar prod runtime · sin procesar jobs · sin contratar · sin secretos impresos · sin commit/merge/push/deploy.
