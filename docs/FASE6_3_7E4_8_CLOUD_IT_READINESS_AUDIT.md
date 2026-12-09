# FASE 6.3.7E.4.8 — Aislamiento de workers y validación final Cloud IT

**Fecha:** 2026-12-09  
**HEAD base:** `ce78b797970aedd85980c1366f9e29a11d094631`  
**Rama:** `feature/backend-security-hardening`  
**Tipo:** Cambio productivo mínimo autorizado + auditoría de readiness (sin deploy).

---

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto / E.4.6–E.4.7 | Recibido |
| 2 | Flag worker storage deletion | Recibido / implementado |
| 3 | Validaciones | Recibido / en ejecución |
| 4 | Entregables readiness | Este documento |
| 5 | Restricciones | Respetado |

---

## 1. Cambio autorizado (productivo)

### 1.1 `StorageDeletionService`

| Requisito | Implementación |
|-----------|----------------|
| Sin var / `0` | Poller habitual (`setInterval` 15s + bootstrap 3s) |
| `DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER=1` | No timers; no procesamiento automático |
| Valor inválido | `throw` en `onModuleInit` (fail-closed) |
| Lógica delete/lifecycle/outbox | **Sin cambios** |
| Cloud IT | `assertCloudItEnvironment` exige flag truthy |

API pública añadida: `parseStorageDeletionWorkerDisableFlag`, `isAutomaticWorkerEnabled()`.

### 1.2 Rutas alternativas de procesamiento automático

Revisión estática: el único arranque automático del batch es `onModuleInit` (interval + timeout).  
`processPendingBatch` permanece invocable explícitamente (tests/ops); **no** se encola solo si el poller está off.

---

## 2. Inventario de workers / arranques (efectos secundarios)

| Componente | Arranque automático | Control IT actual | Riesgo Cloud IT |
|------------|---------------------|-------------------|-----------------|
| **StorageDeletionService** | Poller PENDING storage | **Flag E.4.8** | Mitigado con `=1` |
| **SubscriptionCancellationService** | Poller 20s + bootstrap 4s | **Sin flag** | Bajo si no hay jobs Stripe IT; **riesgo residual** |
| **FcmService** | Init SA si `FIREBASE_SERVICE_ACCOUNT_JSON` | Ausencia de JSON → off | Mitigado sin cred FCM |
| **MailService** | Verify Brevo si mail enabled | `MAIL_ENABLED=false` | Mitigado |
| **AccessRevocationService** | Redis subscribe | Usa Redis IT | Esperado (no procesa PENDING storage) |
| **ChatGateway** presence renew | Timers presencia | Redis IT | Esperado |
| **PrismaService** | `$connect` | PG IT | Esperado |
| Seed / catalog / migrate | Bootstrap prod | Start IT los omite | Mitigado |

**No modificado** (sin autorización): `SubscriptionCancellationService`.  
Recomendación post-GO: flag análogo `DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER` en micro-cambio futuro si hace falta.

---

## 3. Aislamiento integraciones

| Dominio | Control Cloud IT |
|---------|------------------|
| Redis | Modo `private` + host `red-dcc7blei0phs738lpip0`; guard external TLS preservado |
| PostgreSQL | DB `drinkquest_integration_test` + host pin `dpg-…` |
| Stripe | Rechazo `sk_live_*` en env-guard |
| R2 / MinIO | No heredar credenciales prod (política E.4.7) |
| FCM | Sin `FIREBASE_SERVICE_ACCOUNT_JSON` → off |
| Brevo | `MAIL_ENABLED=false` |

Marcador anti-reinicio R1–R8: `/tmp/dq-it-redis-harness-done-<RUN_ID>` + auth dual (`RUN_REDIS_HARNESS` + `REDIS_TEST_AUTHORIZED`); solo `it-01`.

---

## 4. Archivos modificados / creados (esta fase)

| Archivo | Acción |
|---------|--------|
| `src/modules/uploads/storage-deletion.service.ts` | Flag disable poller |
| `src/modules/uploads/storage-deletion.service.spec.ts` | Tests unitarios flag |
| `tools/fase6-3-7e4-7-it-env-guard.mjs` | Exige flag truthy; secondary risk sub-cancel |
| `tools/fase6-3-7e4-7-it-render-start.mjs` | Nota worker disabled |
| `tools/fase6-3-7e4-7-cloud-it-offline.mjs` | Fail-closed flag=0 |
| `docs/FASE6_3_7E4_8_CLOUD_IT_READINESS_AUDIT.md` | Esta acta |

---

## 5. Resultados de pruebas

| Check | Resultado |
|-------|-----------|
| Jest `storage-deletion.service.spec.ts` | **PASS** 17 tests (7 nuevos flag + 10 regresión) |
| Suite completa Jest | **PASS** 112 suites / **1019** tests (+12 skipped) |
| TypeScript `tsc --noEmit` | **PASS** (exit 0) |
| Prisma validate | **PASS** |
| `validate-prisma-migrations.mjs` | **PASS** 60 migrations OK |
| Offline Cloud IT | **PASS** `OFFLINE_CLOUD_IT=PASS` |
| Harness Redis offline | **PASS** `OFFLINE_HARNESS=PASS` |

HEAD verificado: `ce78b797970aedd85980c1366f9e29a11d094631` · rama `feature/backend-security-hardening`.

---

## 6. Git status / diff summary (sin commit)

### Tracked modified (E.4.8 productivo)

```text
src/modules/uploads/storage-deletion.service.ts       | +43 / ~2
src/modules/uploads/storage-deletion.service.spec.ts  | +109
```

### Untracked relevantes Cloud IT (incluir en commit IT)

- `docs/FASE6_3_7E4_6_*.md`, `E4_7_*.md`, `E4_8_*.md` (+ actas E.4.1/E.4.3 si aplica)
- `tools/fase6-3-7e4-3-*` (harness Redis)
- `tools/fase6-3-7e4-7-*` (Cloud IT start/guards/offline/sh)

### Excluir del commit Cloud IT

- `.env*` / secretos / dumps
- `docs/FASE6_3_3*`…`FASE6_3_5*` históricos no necesarios para Cloud IT (opc. commit aparte)
- `docs/FASE6_3_7D7_*` si el diff es ruido CRLF no relacionado
- `src/diagnostics/` si no forma parte del alcance E.4
- `dist/`, coverage, logs

---

## 7. Configuración definitiva Render

Ver `FASE6_3_7E4_7_CLOUD_IT_IMPLEMENTATION.md`.

| Campo | Valor |
|-------|--------|
| Services | `drinkquest-api-integration-test-01` / `…-02` |
| Region / Plan | Ohio / Free |
| Root | `backend` |
| Build | `npm ci && npm run migrate:check && npx prisma generate && npm run build` |
| Start | `node tools/fase6-3-7e4-7-it-render-start.mjs` |
| Health | `/api/v1/health` |
| Auto-Deploy | **Off** |
| Flag crítico | `DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER=1` |
| Redis | Internal `redis://…@red-dcc7blei0phs738lpip0:6379` + pins |
| PG | Internal + `drinkquest_integration_test` |
| JWT | Secretos IT **nuevos**, **compartidos** 01↔02 |

---

## 8. GO / NO_GO — publicación y aprovisionamiento

### GO (tooling + worker isolation listos)

- Unitarias flag + suite 1019 PASS, tsc/prisma/offline PASS.  
- Poller storage deletion controlado por env.  
- Start IT fail-closed sin flag.  
- Aceptar riesgo residual: **SubscriptionCancellationService** poller sin flag (bajo si no hay jobs).

### NO_GO

- Aprovisionar/deploy sin `DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER=1`.  
- Usar `render:start` prod / seed / migrate on boot.  
- Procesar 6 PENDING.  
- Heredar secrets Stripe live / R2 / FCM / Brevo prod.  
- Commit/push/deploy no pedido explícitamente.

---

## 9. Revisión conjunta (evitar microfases)

**Un solo bloque siguiente** tras autorización de commit + Render:

1. Commit rama Cloud IT (include §6).  
2. Crear Web IT-01/02 + env definitiva.  
3. Health → R1–R8 private (`it-01`, un `RUN_ID`).  
4. E.5 HTTP/WS 01↔02 → E.6 E2E.

Sin nuevas microfases de tooling salvo fallo observado en cloud.

---

## 10. Restricciones respetadas

Sin Redis/PG connect · sin backend local · sin migrate/backfill · sin procesar PENDING · sin Render/prod deploy · sin secretos · sin contratar · sin commit/merge/push/deploy.
