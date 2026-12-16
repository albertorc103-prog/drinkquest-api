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

### Continuación live (tras respaldo aprobado — no repetir dump)

Respaldo cerrado:

- Dir: `C:\Users\Beto\Documents\vesper\backups\fase6-3-7e9-6-pg-it-20261216-124627\`
- Dump: `drinkquest_integration_test.pgdump` (261952 B)
- SHA256: `1fe0ab99ada181e823056b02bc7ee03e48035572115bfae7443cf3dde1652cba`
- `pg_restore_list_lines=545`

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
$AuthorizedSha = (git rev-parse HEAD).Trim()   # tras pull del tip E.9.6 con perfiles migrate
# Alternativa fija tras push: $AuthorizedSha = '<SHA tip publicado>'

# --- A. Revalidar respaldo existente (sin nuevo dump) ---
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode revalidate-backup

# --- B+C. Migrar e93+e94 (perfil E9) + postvalidate 62 / E9_POST ---
# Copiar External Database URL IT al portapapeles, luego:
$env:DRINKQUEST_IT_EXPECTED_HEAD = $AuthorizedSha
$env:DRINKQUEST_IT_WRITE_AUTHORIZED = '1'
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode migrate-execute
# Esperado: MIGRATE_DEPLOY=PASS, POSTVALIDATE_PASS, preflight E9_POST GO (62/0/0)

# --- D. Env temporal Stripe SOLO IT-01 (Render Dashboard; no Cursor) ---
# STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET = test (rk_test_ / whsec_)
# BAR_TRIAL_ENABLED=true
# BAR_TRIAL_DAYS=30
# STRIPE_CANCEL_ENABLED=true   # solo ventana fixtures; retirar en restore
# Workers globales OFF; probes temporales OFF
# DRINKQUEST_IT_CLOCK_* ausente salvo ventana gracia G-T-APP
# Cancelaciones Stripe solo bajo fixtures dq_e9_* / manifiesto

# --- E. Deploy IT-01 al SHA autorizado ---
$env:RENDER_API_KEY = '<render>'                 # pegar; no Write-Host
$env:DRINKQUEST_IT_DEPLOY_AUTHORIZED = '1'
$env:DRINKQUEST_IT_EXPECTED_HEAD = $AuthorizedSha
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-deploy-it01.ps1
# Health:
Invoke-WebRequest -UseBasicParsing https://drinkquest-api-integration-test-01.onrender.com/api/v1/health

# --- F. IT-02 sin deploy ---
Invoke-WebRequest -UseBasicParsing https://drinkquest-api-integration-test-02.onrender.com/api/v1/health
# Confirmar en Render que IT-02 sigue en SHA 5fd345f7… (expand-only OK en DB compartida)

# --- G. Webhook E9: activar SOLO tras health + migrate + env OK ---
# Dashboard Stripe: enable we_1UnKJO3bZf7cqrTsyCD5SQdC
# Confirmar webhook prod Sandbox DISABLED; sin otras destinos DrinkQuest activos

# --- H. Execute agrupado ---
$env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_…>'     # pegar; no echo
$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode execute
# Checkout / G-T-INTERACTIVE = MANUAL; no declarar Checkout PASS vía API subscription

# --- I. Restore-resume ante interrupción ---
$env:DRINKQUEST_IT_STRIPE_E9_RESTORE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID = '<runId_del_manifiesto>'
# $env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'   # si hay que purgar fixtures del manifiesto
# + AUTHORIZED/EXECUTE/MUTATE si CLEANUP=1
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode restore-resume
```

**Deploys previstos:** **2** en IT-01 (publicación E.9 + restore env/flags). IT-02: **0**.

---

## 6. Migraciones (62) y IT-02

| Ítem | Valor |
|------|--------|
| Local count | **62** |
| E.9 pendientes esperadas | `20261216120000_e93_commercial_policies`, `20261216140000_e94_trial_eligibility` |
| Tipo | Expand-only (ADD COLUMN / CREATE TABLE / CREATE TYPE; sin DROP TABLE/COLUMN) |
| IT-02 | Código en SHA `5fd345f7…` tolera columnas nuevas; **no** redeploy |
| Fallidas `_prisma_migrations` | Deben ser 0 antes de apply (consulta owner) |

Apply: **una vez**, después de respaldo aprobado + `DRINKQUEST_IT_WRITE_AUTHORIZED=1` + GO — no en esta entrega.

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
| **SHA tip publicado (autorizado deploy IT-01)** | `219a9524106e6d5b45e9ad6d28df56b84d0259a7` |

**E.9 no cerrada** hasta evidencia live (execute + matrices + cleanup + restore).
