# FASE 6.3.7E.4.9 — Cierre de aislamiento y publicación IT

**Fecha:** 2026-12-09  
**Tipo:** Flags workers + validación final + commits locales + rama `integration/cloud-it`  
**Sin push / sin deploy / sin Render create**

---

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto E.4.6–E.4.8 | Recibido |
| 2 | Flag subscription cancellation | Recibido / implementado |
| 3 | Validación final | Recibido / PASS |
| 4 | Git + acta | Recibido / ejecutado |
| 5 | Restricciones | Respetado |

---

## 1. Resultados de pruebas

| Check | Resultado |
|-------|-----------|
| Unitarias storage deletion worker | PASS |
| Unitarias subscription cancellation worker | PASS (nuevas + regresión) |
| Suite Jest | **1025 PASS** / **12 skipped** / 112 suites |
| `tsc --noEmit` | PASS |
| Prisma validate | PASS |
| migrate check (60) | PASS |
| Offline Cloud IT | `OFFLINE_CLOUD_IT=PASS` |
| Harness Redis offline | `OFFLINE_HARNESS=PASS` |

### 1.1 ¿Por qué skipped 11 → 12?

| Suite | Condición | Tests skipped |
|-------|-----------|---------------|
| `account-deletion.integration.spec.ts` | Sin `DRINKQUEST_IT_*` / gate PG IT | **11** (suite IT omitida) |
| `fase6-3-7e3-5-minimal-prisma.diagnostic.spec.ts` | Sin `E35_ASYNC_DIAG_IT=1` | **+1** |

El incremento **no** es regresión: el diagnóstico E.3.5 es un `describe.skip` adicional descubierto por Jest al existir el archivo bajo `src/diagnostics/`.

### 1.2 Cloud IT vs producción

| Modo | Workers outbox |
|------|----------------|
| Producción (flags unset/`0`) | Pollers **activos** (comportamiento habitual) |
| Cloud IT (ambos flags `=1` exigidos por start) | Pollers **off**; fail-closed si faltan o son inválidos |

---

## 2. Inventario final de workers

| Worker / arranque | Flag IT | Estado |
|-------------------|---------|--------|
| StorageDeletionService | `DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER` | Aislado |
| SubscriptionCancellationService | `DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER` | Aislado |
| FcmService | Sin JSON FCM → off | Mitigado |
| MailService | `MAIL_ENABLED=false` | Mitigado |
| AccessRevocation / presence | Redis IT esperado | OK |
| Seed / catalog / migrate on boot | Start IT los bloquea | OK |
| Stripe live | Env-guard rechaza `sk_live_` | OK |

---

## 3. Commits y SHA

_(Completar tras `git commit` — ver §3.1)_

| Rama | Commit | SHA |
|------|--------|-----|
| `feature/backend-security-hardening` | Protecciones workers productivas | `75d73e35b9b434ad873b70832caeba9ba7476911` |
| `integration/cloud-it` | Tooling + actas Cloud IT | *(este commit; ver `git log -1` en la rama)* |

Base previa: `ce78b797970aedd85980c1366f9e29a11d094631`

### 3.1 Comando push posterior (solo cuando se autorice)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
git push -u origin feature/backend-security-hardening
git push -u origin integration/cloud-it
```

**No ejecutado en E.4.9.**

---

## 4. Archivos incluidos / excluidos

### Commit productivo (`feature/backend-security-hardening`)

- `src/modules/uploads/storage-deletion.service.ts`
- `src/modules/uploads/storage-deletion.service.spec.ts`
- `src/modules/subscriptions/subscription-cancellation.service.ts`
- `src/modules/subscriptions/subscription-cancellation.service.spec.ts`

### Commit tooling (`integration/cloud-it`)

- `tools/fase6-3-7e2-*`, `fase6-3-7e3-*`, `fase6-3-7e4-*`
- `docs/FASE6_3_7E*.md` (E.1–E.4.9 cloud/IT)
- `src/diagnostics/` (diagnóstico E.3.5 gated)

### Excluidos

- `.env*` / secretos / dumps / backups con credenciales
- `docs/FASE6_3_3*`, `FASE6_3_5*` smokes prod (fuera de alcance Cloud IT)
- `docs/FASE6_3_7D7_*` (diff CRLF no relacionado)
- `tools/fase6-3-5*` readonly prod smokes
- Artefactos `dist/`, coverage

### Auditoría secretos

- No se stagearon archivos `.env` ni URLs con password.
- Logs/tooling sanitizan URLs Redis/PG.
- JWT/Redis passwords solo vía Render Dashboard (no en git).

---

## 5. Configuración definitiva Render

| Campo | Valor |
|-------|--------|
| Services | `drinkquest-api-integration-test-01` / `…-02` |
| Region / Plan | Ohio / Free |
| Root Directory | `backend` |
| Branch deploy | `integration/cloud-it` (recomendado) |
| Build | `npm ci && npm run migrate:check && npx prisma generate && npm run build` |
| Start | `node tools/fase6-3-7e4-7-it-render-start.mjs` |
| Health | `/api/v1/health` |
| Auto-Deploy | **Off** |

### Variables requeridas (ambos; sin secretos)

```text
DRINKQUEST_IT_ENV=1
DRINKQUEST_IT_INSTANCE_ID=it-01|it-02
SKIP_DB_SEED=1
SKIP_CATALOG_SYNC=1
DRINKQUEST_IT_MIGRATE_ON_BOOT=0
MAIL_ENABLED=false
DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER=1
DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER=1
DRINKQUEST_IT_REDIS_MODE=private
DRINKQUEST_IT_REDIS_HOST_PIN=red-dcc7blei0phs738lpip0
DRINKQUEST_IT_REDIS_SERVICE_ID=red-dcc7blei0phs738lpip0
DRINKQUEST_IT_PG_HOST_PIN=<dpg-… interno>
DRINKQUEST_IT_PG_DB_PIN=drinkquest_integration_test
DATABASE_URL=<internal PG IT>
REDIS_URL=<internal Redis IT redis://…@red-…:6379>
JWT_ACCESS_SECRET=<nuevo IT compartido>
JWT_REFRESH_SECRET=<nuevo IT compartido>
APP_URL / API_BASE_URL / CORS_ORIGINS=<por servicio>
```

Harness (solo corrida autorizada en it-01):  
`DRINKQUEST_IT_RUN_REDIS_HARNESS=1` + `DRINKQUEST_IT_REDIS_TEST_AUTHORIZED=1` + `DRINKQUEST_IT_REDIS_HARNESS_RUN_ID=<uuid>`.

---

## 6. GO / NO_GO

### GO — push + aprovisionar Web IT (fase siguiente autorizada)

- 1025 PASS, tsc/prisma/offline PASS.  
- Ambos workers aislables; Cloud IT exige ambos flags.  
- Commits locales separados (prod vs tooling).  
- Rama `integration/cloud-it` lista.  
- Config Render documentada.

### NO_GO (este prompt)

- Push, merge a main, deploy, crear servicios, conectar Redis/PG, migrar, procesar PENDING.

---

## 7. Restricciones respetadas

Solo cambios autorizados · pruebas offline · commits locales · rama IT · sin push/merge/deploy/Render/conexiones/secretos.
