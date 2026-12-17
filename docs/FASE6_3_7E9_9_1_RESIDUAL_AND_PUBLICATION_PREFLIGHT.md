# FASE 6.3.7 E.9.9.1 — Residuo PaymentMethod + preflight publicación

**Estado:** offline PASS + preflight local PASS (2026-12-17). Detach **preparado y protegido**, no ejecutado desde Cursor.  
**Evidencia aprobada intacta:** G-A, E9-T01/T02. **No** aprobar T11/renewal/D01/E01.

---

## 1. Residuo `pm_1UnQ343bZf7cqrTsoP8TldTW` (e42a2aec)

### 1.1 Evidencia real (`pm-diag` owner)

| Campo | Valor |
|-------|--------|
| `pm_http` | 200 |
| `livemode` | 0 |
| `customer` | `present_fp=6pQ4HAi8` |
| Fixture manifiesto | `cus_Vp4BgK6pQ4HAi8` (`idFp=0dad9363298c`, tail `6pQ4HAi8`) — **match** |
| `type` | `card` |
| `card_present` | 1 |
| **Clasificación certificada** | `ATTACHED_TO_CUSTOMER_NEEDS_DETACH_AUTH` |
| Hipótesis manifiesto | `RESIDUAL_NON_OPERATIVE_MANIFEST_STALE` — **NO certificada** |

`active_count=1` refleja que el PM sigue activo en el manifiesto **y** continúa vinculado al customer fixture en Stripe.

### 1.2 Gates de seguridad e idempotencia (`pm-detach`)

1. **Identidad exacta:** PM = `pm_1UnQ343bZf7cqrTsoP8TldTW`, run = `e42a2aec`, `pm.customer` === `cus_Vp4BgK6pQ4HAi8` (`idFp=0dad9363298c`).
2. **Bloqueo live:** `pm.livemode === true` o `customer.livemode === true` → bloqueo inmediato.
3. **Estado real del cliente:** `GET /v1/customers/cus_Vp4BgK6pQ4HAi8` verifica `deleted === true` (o 404) vs cliente activo.
   - Si el cliente está activo (`deleted !== true`): exige `metadata.dq_e9_run_id === e42a2aec`, `metadata.dq_e9_fixture === 1`, email `e9.e42a2aec.clockok@it.drinkquest.invalid`, y `GET /v1/subscriptions?customer=...&status=all` con **0 suscripciones activas** y **0 suscripciones ajenas** al manifiesto (fail-closed si no se puede verificar).
   - Si el cliente está eliminado (`deleted === true` / 404): mantiene la verificación de pertenencia por ID/fingerprint del manifiesto y pasa al intento de detach **sin suponer éxito**.
4. **Scope único:** exige `DRINKQUEST_IT_STRIPE_E9_PM_DETACH_ONLY_ID=pm_1UnQ343bZf7cqrTsoP8TldTW` y rechaza `DRINKQUEST_IT_STRIPE_E9_CLEANUP=1`. No toca ningún otro recurso ni históricos.
5. **Diagnóstico real sin PASS artificial:** si Stripe rechaza `POST /v1/payment_methods/:id/detach` (por ejemplo, 400/404 `customer_already_deleted_detach_rejected` o 403 `permission_insufficient_payment_methods_write`), escribe evidencia `verified=false`, imprime clase/HTTP/type/code sanitizados y termina con error (exit != 0); no reconcilia el manifiesto.
6. **Re-consulta obligatoria post-detach:** tras HTTP 200 de detach, re-consulta `GET /v1/payment_methods/:id` y exige `livemode=0` y `customer=null` (`DETACH_VERIFIED=1`), escribiendo `backups/fase6-3-7e9-runs/e42a2aec/pm-detach-evidence.json` (sin secretos ni datos de tarjeta).
7. **Reconciliación condicionada a evidencia real:** `manifest-reconcile-pm` rechaza ejecutarse si no existe `pm-detach-evidence.json` con `verified=true`, `postCustomerNull=true` y `livemode=false`. Es idempotente si ya se reconcilió o si el PM ya estaba `customer=null`.
8. **Sin eliminación física fingida:** Stripe no expone DELETE físico de PaymentMethod (`physicallyDeleted=false`).

### 1.3 Permiso mínimo de la Restricted Key (`rk_test_…`)

| Permiso | Nivel | Uso |
|---------|-------|-----|
| **Payment methods** | **Write** (`PaymentMethods:Write`) | **Mínimo indispensable** para `POST /v1/payment_methods/:id/detach` |
| Payment methods | Read (`PaymentMethods:Read`) | `GET /v1/payment_methods/:id` (diag + verificación post-detach) |
| Customers | Read (`Customers:Read`) | `GET /v1/customers/:id` (estado real / `deleted`) |
| Subscriptions | Read (`Subscriptions:Read`) | Verificar ausencia de suscripciones activas o ajenas al run |

**No** crear otra clave. **No** ampliar permisos automáticamente.

#### Procedimiento si falta `PaymentMethods:Write` (alta temporal y retirada)

1. Stripe Dashboard (Test mode / Sandbox DrinkQuest) → **Developers** → **API keys** → abrir la restricted key existente (`rk_test_…`).
2. En **Payment methods**, cambiar temporalmente a **Write** (conservar Customers Read y Subscriptions Read; no añadir otros permisos Write).
3. Ejecutar el comando PowerShell agrupado (§1.4) en esa única sesión.
4. Confirmar `DETACH_VERIFIED=1`, `active_count_now=0` y `E9_AUTOMATE_RESIDUAL_PM_DETACH_EXECUTE=DONE`.
5. Volver inmediatamente al mismo path en Stripe Dashboard y **retirar Write** en **Payment methods** (dejar **Read** o **None**, según el mínimo operativo previo).

### 1.4 Comando PowerShell agrupado (owner; diag → detach → verify → reconcile + limpieza auth)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend

# 0) Verificación offline previa (0 llamadas Stripe)
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode residual-pm-detach-prepare

# 1) Ejecución agrupada autorizada (diag RO -> detach -> GET verify -> manifest reconcile -> Clear-TemporaryAuth en finally)
# Reemplazar <rk_test_...> en memoria de la sesión sin guardarlo en disco ni imprimirlo
$env:DQ_IT_STRIPE_SECRET_KEY='<rk_test_...>'
$env:DRINKQUEST_IT_STRIPE_E9_PM_DETACH_AUTHORIZED='1'
$env:DRINKQUEST_IT_STRIPE_E9_PM_DETACH_EXECUTE='1'
$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED='1'
$env:DRINKQUEST_IT_STRIPE_E9_PM_DETACH_ONLY_ID='pm_1UnQ343bZf7cqrTsoP8TldTW'
Remove-Item Env:DRINKQUEST_IT_STRIPE_E9_CLEANUP -ErrorAction SilentlyContinue

.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode residual-pm-detach-execute
# Esperado:
# - pm-diag: customer_exact_match=1, gate_code=identity_ok_*
# - pm-detach: detach_http=200, post_customer=null, DETACH_VERIFIED=1
# - manifest-reconcile-pm: active_count_now=0, MANIFEST_RECONCILE_PM=DONE
# - E9_TEMPORARY_AUTH_CLEARED=1 (siempre en finally, incluso ante error)
# Luego: retirar Payment methods: Write en Stripe Dashboard si se habilitó temporalmente.
```

### 1.5 Fix cleanup futuros runs

`cleanupManifestResources` en `tools/fase6-3-7e9-stripe-live-runner.mjs` ya gestiona `payment_method` de forma idempotente (detach si hay customer; marca `residual_non_operative` / `absent` sin declarar eliminación física).

---

## 2. Restore-resume: anunciado vs efectivo

| Anunciado | Efectivo en e42a2aec |
|-----------|----------------------|
| Cleanup fixtures | Sí: schedule, sub, customer (manifiesto), clock |
| PaymentMethod | **No** — continúa adjunto en Stripe (pendiente detach §1.4) |
| Disable webhook E9 | **No** automático (permanecen ambos deshabilitados) |
| Restore flags IT-01 Stripe/trial | **No** automático |
| Auth clear | Sí (`E9_TEMPORARY_AUTH_CLEARED=1`) |

---

## 3. Preflight publicación E.9.9 (mantenido aprobado)

| Check | Resultado |
|-------|-----------|
| Offline residual + detach-prepare + automate offline | **PASS** |
| Jest focalizado (policy / state / cancel port) | **PASS** (3 suites / 13 tests) |
| Jest suite backend completa | **PASS** (120 suites / 1067 tests; 2/12 skipped) |
| `npx tsc --noEmit` / `npx prisma validate` / `npm run migrate:check` / `npm run build` | **PASS** |

### Commit selectivo posterior (19 archivos; ajenos fuera)

```
src/modules/payments/bar-stripe-checkout.service.ts
src/modules/subscriptions/subscription-provider-cancellation.port.ts
tools/fase6-3-7e9-stripe-automate.ps1
tools/fase6-3-7e9-stripe-credentials.mjs
tools/fase6-3-7e9-stripe-live-runner.mjs
tools/fase6-3-7e9-stripe-prep.mjs
tools/fase6-3-7e9-7-grouped-deploy.ps1
tools/fase6-3-7e9-7-grouped-deploy-offline.mjs
tools/fase6-3-7e9-7-render-response.mjs
tools/fase6-3-7e9-8-pg-revoke.ps1
tools/fase6-3-7e9-8-pg-session-check.mjs
tools/fase6-3-7e9-8-stripe-final.ps1
tools/fase6-3-7e9-9-schedule-recovery.mjs
tools/fase6-3-7e9-9-1-residual-and-preflight.mjs
docs/FASE6_3_7E9_7_GROUPED_DEPLOY_AUTOMATION.md
docs/FASE6_3_7E9_7_1_DEPLOY_RESPONSE_RECOVERY.md
docs/FASE6_3_7E9_8_PG_ROTATION_AND_STRIPE_READINESS.md
docs/FASE6_3_7E9_9_STRIPE_SCHEDULE_RECOVERY.md
docs/FASE6_3_7E9_9_1_RESIDUAL_AND_PUBLICATION_PREFLIGHT.md
```

**Excluir:** FASE6_3_5*, E7/E8 y demás cambios ajenos del working tree.

---

## 4. GO / NO_GO

| Etapa | Veredicto |
|-------|-----------|
| Validaciones offline + `residual-pm-detach-prepare` | **GO** |
| Clasificación real `ATTACHED_TO_CUSTOMER_NEEDS_DETACH_AUTH` | **GO** |
| Certificar `RESIDUAL_NON_OPERATIVE_MANIFEST_STALE` | **NO_GO** |
| Detach selectivo por el owner (`residual-pm-detach-execute`) con `PaymentMethods:Write` temporal | **GO** |
| Reconciliar manifiesto solo tras `pm-detach-evidence.json` (`verified=true`, `postCustomerNull=true`) | **GO** |
| PASS artificial si Stripe rechaza detach (cliente eliminado / 403) | **NO_GO** |
| Crear clave nueva / ampliar permisos automáticamente / activar webhooks | **NO_GO** |
| Operaciones Stripe desde Cursor | **NO_GO** |
| Commit / push / merge / deploy (IT-01 o IT-02) | **NO_GO** hasta autorización |
| Aprobar T11 / renewal / D01 / E01 | **NO_GO** (solo G-A y E9-T01/T02 siguen aprobados) |
