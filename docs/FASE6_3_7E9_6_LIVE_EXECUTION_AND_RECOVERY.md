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

```powershell
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode offline
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode backup-prepare
# Copiar External Database URL IT al portapapeles, luego:
$env:DRINKQUEST_IT_BACKUP_AUTHORIZED = '1'
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode backup-execute
# Verificar MANIFEST.json + SHA256 + pg_restore --list (E.2.2). No restaurar aún.
```

### B. Migraciones + publicación IT-01 (manual; 1 deploy)

```powershell
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode migrate-precheck
# Tras backup aprobado + GO explícito:
# DRINKQUEST_IT_WRITE_AUTHORIZED=1 + URL IT → migrate deploy UNA vez (script E.2.2 / release IT-01)
# Deploy IT-01 al SHA E.9.6 (este commit), env:
#   Stripe Sandbox secrets
#   BAR_TRIAL_ENABLED=true
#   BAR_TRIAL_DAYS=30
#   STRIPE_CANCEL_ENABLED=true  (solo ventana fixtures; quitar en G)
#   Workers globales OFF; probes temporales OFF
#   DRINKQUEST_IT_CLOCK_* ausente salvo ventana G-T-APP
# IT-02: NO desplegar (SHA anterior; expand-only OK)
# Webhook E9: permanece DISABLED hasta C
```

**Deploys previstos:** **2** en IT-01 (publicación E.9 + restore env/flags). IT-02: **0**.

### C. Health + activar webhook E9 (Dashboard manual)

Health IT-01 OK → enable endpoint `we_1UnKJO3bZf7cqrTsyCD5SQdC` → confirmar prod Sandbox webhook **disabled**.

### D. Execute agrupado

```powershell
$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'   # o 0 para dejar manifiesto
# $env:DRINKQUEST_IT_STRIPE_E9_GROUPS = 'G-A,G-T-CLOCK,G-T-APP,G-I'  # opcional
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode execute
```

Completar `G-T-INTERACTIVE` / Checkout a mano; no mezclar veredicto Checkout con clock API.

### E–J. Cleanup → pending → disable E9 → retirar flags → restore DB → health → webhook histórico

```powershell
$env:DRINKQUEST_IT_STRIPE_E9_RESTORE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID = '<runId>'
# opcional purge fixtures: CLEANUP=1 + AUTHORIZED/EXECUTE/MUTATE
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode restore-resume
```

Restauración PG: proceso E.2.2 / `pg_restore` contra IT **solo** con autorización explícita y tras cleanup Stripe; verificar IT-01 e IT-02 health. Webhook histórico: reactivar **sin** reenviar eventos E9 a prod.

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
| **SHA código E.9.6** | `f70e3f094489a03e12bdf55a6369d5fa97588afe` |
| **SHA tip publicado E.9.6** | `9c7f802d02abd1a9bc751dc4c370ffcf3cf8749a` |

**E.9 no cerrada** hasta evidencia live (execute + matrices + cleanup + restore).
