# FASE 6.3.7 E.9.6 — Live execution, Test Clocks, respaldo y recuperación

**Estado:** implementación offline + runner live **gated** (no execute desde Cursor; no deploy).  
**Rama:** `integration/cloud-it`  
**Alcance:** `backend/` únicamente.

---

## 1. Confirmación de recepción (prompt)

| Apartado | Contenido |
|----------|-----------|
| 1 | Contexto E.1–E.8 + E.9.1–E.9.5; pins Stripe/webhook; SHA tip `b20df3d…` / código `f302e4d…`; IT-01/02 SHAs; Postgres IT Available |
| 2 | Objetivo: runner real, Test Clocks, respaldo, migraciones controladas, ejecución agrupada PowerShell |
| 3 | Test Clocks + reloj DrinkQuest IT; Checkout vs ciclo suscripción; permiso exacto |
| 4 | Respaldo E.2.2, migrate, deploy prep, secuencia A–J, manifiesto, restore-resume, commit/push selectivo, **no desplegar** |
| 5 | Restricciones (no Stripe live desde Cursor, no execute, no secretos, no Render/migrate/deploy, preservar git pendiente) |

---

## 2. Qué se entregó

### Relojes

| Reloj | Mecanismo | Uso |
|-------|-----------|-----|
| **Stripe Test Clock** | `POST /v1/test_helpers/test_clocks` + `advance` + poll `status=ready` | Trial 30d, fin trial, 1.er cobro ok/fail, renovaciones, downgrade schedule, cancel period end |
| **DrinkQuest app clock** | `DRINKQUEST_IT_CLOCK_ENABLED=1` + `DRINKQUEST_IT_CLOCK_OFFSET_MS` | Solo gracia 7d sticky en IT; `resolveAppNow()` en `BarAccessService` |
| **Wall clock servidor** | Sin cambios | Prohibido modificar reloj global |

`DRINKQUEST_IT_ALLOW_PROD_CLOCK` existe como kill-switch negativo: en `NODE_ENV=production` el offset **no** aplica salvo ese flag (no usar en prod real).

### Runner live

- `tools/fase6-3-7e9-stripe-live-runner.mjs` — **implementado** (ya no lanza `e9_live_not_enabled_in_this_window`).
- Gates: `AUTHORIZED` + `EXECUTE` + `MUTATE`.
- Manifiesto: `../backups/fase6-3-7e9-runs/<runId>/manifest.json` (fuera de confianza solo-metadata).
- Cleanup solo recursos del manifiesto + `dq_e9_run_id`.
- **Checkout real ≠** creación directa de suscripción: rutas Checkout quedan `MANUAL` / `G-T-INTERACTIVE`.

### Respaldo / migrate

- Wrapper: `tools/fase6-3-7e9-6-backup-it.ps1` → reutiliza E.2.2 (`fase6-3-7e2-2-run-backup-it.ps1`).
- Precheck migraciones: `tools/fase6-3-7e9-6-migrate-precheck.mjs` (62 locales; e93/e94 expand-only).
- **No** aplica migrate en esta ventana.

### Automatización

`fase6-3-7e9-stripe-automate.ps1` modos:

`offline` | `backup-prepare` | `backup-execute` | `migrate-precheck` | `credentials-check` | `execute` | `restore-resume`

---

## 3. Permiso Stripe exacto que falta

Conceder **únicamente** en la Restricted key (`rk_test_`) ya validada:

| Recurso Dashboard | Ops | Ruta UI |
|-------------------|-----|---------|
| **Test Clocks** | **Read + Write** | Developers → API keys → Restricted key → **Test helpers → Test clocks** |

**No conceder (redundante / prohibido):** Refunds Write, Products Write, Prices Write, Webhook Endpoints Write.

**Eventos webhook adicionales:** ninguno indispensable. Opcionales (`trial_will_end`, `subscription_schedule.*`) siguen fuera; el runner observa estado vía API + poll del clock.

Tras conceder Test Clocks, un `credentials-check` **no** los valida (solo lecturas Accounts/Prices/Products/Webhooks). La primera prueba real es `execute` o un probe manual acotado del propietario: `POST /v1/test_helpers/test_clocks` (fuera de Cursor).

---

## 4. Casos manuales / interactivos

| Grupo | Casos | Motivo |
|-------|-------|--------|
| `G-T-INTERACTIVE` | T04 abandonado, T05–T08 elegibilidad/admin, B06 Checkout pago real | Requiere UI Checkout / sesión humana |
| `C04` | Upgrade SCA pending | Puede exigir 3DS en Dashboard/cliente |
| Activación webhook E9 | Dashboard | Prohibido desde Cursor |
| Restore webhook histórico | Dashboard | Evitar replay E9 → prod |

**No declarar Checkout aprobado** si solo se creó `Subscription` vía API + Test Clock.

---

## 5. Secuencia agrupada (PowerShell del propietario)

### Carga segura de credenciales (no imprimir)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend

# PostgreSQL IT — External URL al portapapeles (Render), luego backup-execute carga vía E.2.2
# Stripe — pegar en variables de proceso (no echo):
# $env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_…>'   # pegar; no Write-Host
# $env:DQ_IT_STRIPE_WEBHOOK_SECRET = '<whsec_…>' # opcional precheck

# Render — solo Dashboard / CLI del propietario (no Cursor)
```

### A. Precheck + respaldo

Preflight del dump usa perfil **E9** (baseline aplicado **60**; pendientes exactas `e93` + `e94`). El perfil E2 histórico (58 + device/storage) permanece por defecto en E.2.1/E.2.2.

```powershell
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode offline
# Validación puntual de perfiles (sin red): 
# node .\tools\fase6-3-7e2-1-postgresql-it-preflight.mjs --profile-offline-test
# Copiar External Database URL IT al portapapeles, luego:
$env:DRINKQUEST_IT_BACKUP_AUTHORIZED = '1'
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode backup-execute
# Verificar MANIFEST.json + SHA256 + pg_restore --list (E.2.2). No restaurar aún.
```

### Rotación PG + despliegue definitivo (post-migrate aprobado)

**Estado DB:** 62 aplicadas / 0 pendientes / 0 fallidas; health IT-01/IT-02 OK.  
**Usuario PG vigente:** `drinkquest_test_v2` (legacy `drinkquest_test` = comprometido; **nunca restaurar**).  
**IT-02:** compatible sin cambio de código (runtime no fija usuario); conservar SHA `5fd345f7…` y solo redeploy del mismo SHA para aplicar `DATABASE_URL`.  
**Acceso externo PG:** bloqueado. El runner Stripe live **no** necesita PG desde PowerShell (solo API Stripe + HTTP IT). Herramientas PG futuras: IP `/32` temporal — **no** reabrir `0.0.0.0/0`.  
**Respaldo histórico** con credencial anterior: sigue válido (SHA `1fe0ab99…`); no regenerar.

#### Variables exactas IT-01 (Render Dashboard → Environment → Save, luego deploy)

| Variable | Valor exacto |
|----------|----------------|
| `DATABASE_URL` | Internal URL con usuario `drinkquest_test_v2` (ya guardada; no reimprimir) |
| `DRINKQUEST_IT_PG_USER_PIN` | `drinkquest_test_v2` |
| `DRINKQUEST_IT_PG_DB_PIN` | `drinkquest_integration_test` |
| `DRINKQUEST_IT_PG_HOST_PIN` | host interno `dpg-dc70vra9…` (el mismo pin ya usado en IT) |
| `STRIPE_SECRET_KEY` | reutilizar `$env:DQ_IT_STRIPE_SECRET_KEY` (rk_test_; pegar en Dashboard; no echo) |
| `STRIPE_WEBHOOK_SECRET` | reutilizar `$env:DQ_IT_STRIPE_WEBHOOK_SECRET` (whsec_ del endpoint E9) |
| `STRIPE_PRICE_EXPLORER` | `price_1TpzXk3bZf7cqrTscPlvWVTe` |
| `STRIPE_PRICE_INTERMEDIATE` | `price_1TpzaG3bZf7cqrTs0KmSStHJ` |
| `STRIPE_PRICE_LEGEND` | `price_1Tpzbi3bZf7cqrTswAMvRjjW` |
| `BAR_TRIAL_ENABLED` | `true` |
| `BAR_TRIAL_DAYS` | `30` |
| `BAR_GRACE_DAYS` | `7` |
| `STRIPE_CANCEL_ENABLED` | `true` (solo ventana fixtures; retirar en restore) |
| `DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER` | `1` |
| `DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER` | `1` |
| `DRINKQUEST_IT_CLOCK_ENABLED` | *ausente* / `0` (solo ventana gracia G-T-APP) |
| `DRINKQUEST_IT_CLOCK_OFFSET_MS` | *ausente* salvo gracia IT |

IT-02: solo confirmar `DATABASE_URL` con `drinkquest_test_v2` (Save only ya hecho). **No** poner flags Stripe/trial en IT-02.

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
git pull
$AuthorizedSha = (git rev-parse HEAD).Trim()   # tip con rotación PG + E.9.6

# Offline rotación (opcional, sin secretos)
node .\tools\fase6-3-7e9-6-pg-user-rotation-offline.mjs

# --- A. Stripe env en IT-01 (Dashboard) usando credenciales ya en sesión ---
# No Write-Host de secretos. Pegar desde $env:DQ_IT_STRIPE_SECRET_KEY / WEBHOOK_SECRET.
# Prices/trial/workers: tabla arriba.

# --- B. Deploy IT-01 (nuevo SHA + DATABASE_URL v2 + Stripe) ---
$env:RENDER_API_KEY = $env:RENDER_API_KEY   # ya autenticado; no echo
$env:DRINKQUEST_IT_DEPLOY_AUTHORIZED = '1'
$env:DRINKQUEST_IT_EXPECTED_HEAD = $AuthorizedSha
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-deploy-it01.ps1
Invoke-WebRequest -UseBasicParsing https://drinkquest-api-integration-test-01.onrender.com/api/v1/health

# --- C. Efectivizar DATABASE_URL en IT-02 (mismo SHA 5fd345f7…) ---
$env:DRINKQUEST_IT_DEPLOY_AUTHORIZED = '1'
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-redeploy-it02-env.ps1
Invoke-WebRequest -UseBasicParsing https://drinkquest-api-integration-test-02.onrender.com/api/v1/health

# --- D. Verificar SHA + PG nueva (vía health/logs Render; sin External URL) ---
# IT-01 commit = $AuthorizedSha; IT-02 commit = 5fd345f7a9ca824104ff528b72a5535d0086dea9
# Logs: sin errores pg_user_legacy / auth fail; DB/Redis OK

# --- E. Revocar drinkquest_test SOLO cuando ---
# 1) B+C live  2) health ambos OK  3) métricas/sesiones PG sin conexiones del user antiguo
# 4) entonces Delete credential drinkquest_test en Render (no desde Cursor)

# --- F. Webhook E9 manual (tras D) ---
# Enable we_1UnKJO3bZf7cqrTsyCD5SQdC; prod Sandbox disabled

# --- G. Execute agrupado (Stripe API; no requiere PG externo) ---
# Reutiliza $env:DQ_IT_STRIPE_SECRET_KEY ya cargada (no reimprimir)
$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode execute

# --- H. Restore flags Stripe; conservar PG v2 ---
$env:DRINKQUEST_IT_STRIPE_E9_RESTORE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID = '<runId>'
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode restore-resume
# Dashboard IT-01: quitar/false BAR_TRIAL_ENABLED, STRIPE_CANCEL_ENABLED, STRIPE_* temporales si aplica
# NUNCA restaurar DATABASE_URL con drinkquest_test
# Redeploy IT-01 limpio de flags = 2º deploy previsto
```

**Deploys:** IT-01 = 1 (E.9+Stripe+PG v2) + 1 restore flags; IT-02 = 1 redeploy **mismo** SHA solo para env.

---

## 6. Migraciones (62) y IT-02

| Ítem | Valor |
|------|--------|
| Local count | **62** |
| E.9 pendientes esperadas | `20261216120000_e93_commercial_policies`, `20261216140000_e94_trial_eligibility` |
| Tipo | Expand-only (ADD COLUMN / CREATE TABLE / CREATE TYPE; sin DROP TABLE/COLUMN) |
| IT-02 | Código SHA `5fd345f7…` compatible con `drinkquest_test_v2` (sin pin de usuario en runtime); redeploy **mismo** SHA solo para env |
| Migraciones | **Aplicadas** (62/0/0) — no repetir |
| PG user | Operativo `drinkquest_test_v2`; legacy `drinkquest_test` rechazado por guardas |

---

## 7. Validaciones offline realizadas (Cursor)

- `node tools/fase6-3-7e9-stripe-prep.mjs`
- `node tools/fase6-3-7e9-stripe-manifest.mjs`
- `node tools/fase6-3-7e9-stripe-test-clocks.mjs`
- `node tools/fase6-3-7e9-stripe-live-runner.mjs offline`
- `node tools/fase6-3-7e9-6-migrate-precheck.mjs offline`
- `.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode offline`
- Spec `app-clock.util.spec.ts` (jest)

**No** ejecutado: Stripe mutate, backup dump real, migrate, deploy, webhook enable.

---

## 8. Recuperación / restore-resume

1. Conservar `backups/fase6-3-7e9-runs/<runId>/manifest.json` + `results.json` (no borrar si falla a mitad).
2. `RESUME_RUN_ID` + `RESTORE=1` (+ `CLEANUP=1` si hay que purgar fixtures).
3. Cleanup **solo** IDs del manifiesto; históricos Legend intactos.
4. Dedup webhook: reentrega Stripe si `failedAt`.
5. Disable E9; no replay a `drinkquest-api.onrender.com`.
6. Quitar `BAR_TRIAL_ENABLED`, `STRIPE_CANCEL_ENABLED`, `DRINKQUEST_IT_CLOCK_*` de IT-01.
7. Restore PG desde dump E.9.6 si la DB quedó inconsistente (auth WRITE/backup policies E.2.2).

---

## 9. Bloqueos técnicos reales

| Bloqueo | Severidad | Acción owner |
|---------|-----------|--------------|
| **Test Clocks** no concedido en `rk_test_` | Alto | Conceder Read+Write únicamente |
| Checkout UI no automatizable aquí | Medio | Ventana interactiva manual |
| Webhook enable solo Dashboard | Medio | Paso C manual |
| Postgres Free expira **30 dic 2026** | Medio | Renovar / export antes |
| External PG `0.0.0.0/0` | Info | No cambiar reglas automáticamente |
| IT-01/02 aún en SHA antiguos | Info | Deploy IT-01 al SHA E.9.6 cuando autorice |
| DEC-09 IVA | Bajo | Contador; no tocar precios |

---

## 10. Archivos tocados (E.9.6)

- `src/common/time/app-clock.util.ts` (+ spec)
- `src/modules/subscriptions/bar-access.service.ts`
- `tools/fase6-3-7e9-stripe-prep.mjs`
- `tools/fase6-3-7e9-stripe-manifest.mjs`
- `tools/fase6-3-7e9-stripe-test-clocks.mjs`
- `tools/fase6-3-7e9-stripe-live-runner.mjs`
- `tools/fase6-3-7e9-stripe-automate.ps1`
- `tools/fase6-3-7e9-6-backup-it.ps1`
- `tools/fase6-3-7e9-6-migrate-precheck.mjs`
- `docs/FASE6_3_7E9_6_LIVE_EXECUTION_AND_RECOVERY.md`

---

## 11. SHA

| Ref | SHA |
|-----|-----|
| Tip pre-E.9.6 (publicado tip) | `b20df3d7483fb3c8841585a2b743e4260decc446` |
| Código E.9.5 | `f302e4d7d5610c21b0098c93367fe08cfd23d98f` |
| IT-01 autorizado (servidor) | `9fe85e3d4889c23cf1f062013b7ca7dcc23557b6` |
| IT-02 autorizado (servidor) | `5fd345f7a9ca824104ff528b72a5535d0086dea9` |
| **SHA código E.9.6 (runner/clocks)** | `f70e3f094489a03e12bdf55a6369d5fa97588afe` |
| **SHA código migrate/preflight E.9.6** | `9317f8367ec110da4bf645a28d515099a12c044f` |
| **SHA rotación PG + deploy prep** | `fdd69f508a45a96307aa7f4a1617889ec35549bf` |
| **SHA tip autorizado deploy IT-01** | _(tras push docs tip; usar `git rev-parse HEAD`)_ |

**E.9 no cerrada** hasta evidencia live (execute + matrices + cleanup + restore).
