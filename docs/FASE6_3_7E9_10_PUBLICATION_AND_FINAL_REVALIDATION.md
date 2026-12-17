# FASE 6.3.7 E.9.10 — Publicación en `integration/cloud-it`, Deploy IT-01 y Revalidación Comercial Definitiva

**Estado:** Publicación selectiva en `integration/cloud-it` autorizada y preparada; deploy IT-01 y revalidación comercial **preparados y gated** (no ejecutados desde Cursor).  
**E.9 permanece abierta** hasta obtener evidencia funcional real completa (Stripe + HTTP/backend/PostgreSQL/webhooks DrinkQuest) y restauración efectiva final de Render + confirmación de webhooks deshabilitados.

---

## 1. Cierre verificado del run `e42a2aec`

Evidencia real confirmada por el owner (los 5 recursos resueltos; **no repetir cleanup**):

- `customer_exact_match=1`, `customer_deleted=1`, `active_commercial=0`, `foreign=0`.
- `detach_http=200`, `post_customer=null`, `post_livemode=0`, `DETACH_VERIFIED=1`, `physically_deleted=0`.
- `MANIFEST_RECONCILE_PM=DONE`, `active_count_now=0`, `E9_TEMPORARY_AUTH_CLEARED=1`.
- Evidencia previa conservada intacta: **solo `G-A` y `E9-T01/T02`** (Stripe). Ningún otro caso se aprueba artificialmente.

---

## 2. Publicación selectiva en `integration/cloud-it`

- **Rama publicada:** `integration/cloud-it` (sin `--force`).
- **`main`:** intacta (`01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38`), sin tocar producción ni Android.
- **IT-01 live previo:** `e294a4d6d3d36ea701177827579c6195ca43e3fa`.
- **IT-02 live pin inmutable:** `5fd345f7a9ca824104ff528b72a5535d0086dea9` (sin deploy, sin variables Stripe).
- **SHA nuevo autorizado para deploy IT-01:** el tip publicado en `origin/integration/cloud-it` por este commit selectivo (verificar con `git rev-parse HEAD` / `git rev-parse origin/integration/cloud-it`).

### Alcance del commit selectivo (24 archivos; ajenos excluidos)

- Backend + regresiones unitarias:
  - `src/modules/payments/bar-stripe-checkout.service.ts`
  - `src/modules/payments/bar-stripe-checkout.service.spec.ts`
  - `src/modules/subscriptions/subscription-provider-cancellation.port.ts`
  - `src/modules/subscriptions/subscription-provider-cancellation.port.spec.ts`
- Tooling E.9 / E.9.7 / E.9.8 / E.9.9 / E.9.9.1 / E.9.10:
  - `tools/fase6-3-7e9-stripe-automate.ps1`
  - `tools/fase6-3-7e9-stripe-credentials.mjs`
  - `tools/fase6-3-7e9-stripe-live-runner.mjs`
  - `tools/fase6-3-7e9-stripe-prep.mjs`
  - `tools/fase6-3-7e9-7-grouped-deploy.ps1`
  - `tools/fase6-3-7e9-7-grouped-deploy-offline.mjs`
  - `tools/fase6-3-7e9-7-render-response.mjs`
  - `tools/fase6-3-7e9-8-pg-revoke.ps1`
  - `tools/fase6-3-7e9-8-pg-session-check.mjs`
  - `tools/fase6-3-7e9-8-stripe-final.ps1`
  - `tools/fase6-3-7e9-9-schedule-recovery.mjs`
  - `tools/fase6-3-7e9-9-1-residual-and-preflight.mjs`
  - `tools/fase6-3-7e9-10-final-revalidation.mjs`
  - `tools/fase6-3-7e9-10-it01-deploy-and-run.ps1`
- Actas E.9.7 → E.9.10:
  - `docs/FASE6_3_7E9_7_GROUPED_DEPLOY_AUTOMATION.md`
  - `docs/FASE6_3_7E9_7_1_DEPLOY_RESPONSE_RECOVERY.md`
  - `docs/FASE6_3_7E9_8_PG_ROTATION_AND_STRIPE_READINESS.md`
  - `docs/FASE6_3_7E9_9_STRIPE_SCHEDULE_RECOVERY.md`
  - `docs/FASE6_3_7E9_9_1_RESIDUAL_AND_PUBLICATION_PREFLIGHT.md`
  - `docs/FASE6_3_7E9_10_PUBLICATION_AND_FINAL_REVALIDATION.md`

**Excluidos expresamente:** `backups/` (manifiestos/evidencias locales), `.env*`, secretos, docs `FASE6_3_5*`, tooling/docs `FASE6_3_7D7/E4/E5/E6/E7/E8` y cualquier cambio ajeno del working tree.

---

## 3. Preparación del despliegue único de IT-01

### 3.1 Verificación previa en solo lectura (`predeploy-ro`)

No se asume que `restore-resume` restauró Render. Antes de desplegar, `-Mode predeploy-ro` comprueba sin mutar nada:

1. Variables Stripe realmente presentes en Render IT-01 (`STRIPE_SECRET_KEY` presencia, `STRIPE_WEBHOOK_SECRET` presencia, `STRIPE_PRICE_*`, `BAR_TRIAL_ENABLED`, `BAR_TRIAL_DAYS`, `BAR_GRACE_DAYS`, `STRIPE_CANCEL_ENABLED`, `DRINKQUEST_IT_CLOCK_OFFSET_MS`).
2. Aislamiento de IT-02: **0 variables Stripe**, SHA inmutable `5fd345f7a9ca824104ff528b72a5535d0086dea9`.
3. PostgreSQL `drinkquest_test_v2` preservado en ambas instancias (bloquea cualquier referencia a `drinkquest_test`).
4. Workers globales deshabilitados (`DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER=1`, `DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER=1`).
5. `/api/v1/health` HTTP 200 y commit SHA live en ambas instancias.
6. Stripe RO (`credentials-check` con `REQUIRE_WEBHOOK_DISABLED=1`): webhook E9 (`we_1UnKJO3bZf7cqrTsyCD5SQdC`) **DISABLED** y webhook Sandbox → producción **DISABLED**.
7. Ausencia de variables de autorización temporal anteriores en la sesión PowerShell.

### 3.2 Número mínimo de despliegues

| Fase | IT-01 | IT-02 | Notas |
|------|-------|-------|-------|
| Publicar fix schedules/cancel/BAR delete | **1** (`deploy-it01-only`) | **0** | Consume env Stripe Sandbox ya existente; sin migrar ni respaldar |
| Cierre efectivo Render (`restore-render-it01`) | **1** (al cerrar E.9) | **0** | Aplica `BAR_TRIAL_ENABLED=false`, `STRIPE_CANCEL_ENABLED=false` y retira `DRINKQUEST_IT_CLOCK_OFFSET_MS` si se usó |
| Opcional: ventana `DRINKQUEST_IT_CLOCK_OFFSET_MS` en Render IT-01 | +1 (solo si se inyecta por env de Render para E9-T14/T15/F03) | **0** | Evitable si se valida con harness/config temporal controlada |

**Mínimo absoluto para publicar y revalidar:** **1 despliegue en IT-01** (2 totales con el cierre efectivo de Render; **0 despliegues en IT-02**).

---

## 4. Permisos mínimos de la Restricted Key (`rk_test_…`) en una sola revisión

Configurar una sola vez sobre la restricted key existente (sin crear otra clave ni activar live):

| Recurso Stripe | Nivel mínimo | Propósito |
|----------------|--------------|-----------|
| Accounts | Read | Pin `acct_1Tpypj3bZf7cqrTs` |
| Prices / Products | Read | Validar los 3 Price IDs |
| Webhook endpoints | Read | Confirmar DISABLED/ENABLED sin mutar por API |
| Events | Read | Revisión RO de eventos pendientes al cierre |
| Invoices | Read | Verificar prorrateo, primer cobro fallido y renovación fallida |
| Customers | Write | Crear/actualizar default PM/eliminar fixtures del manifiesto |
| PaymentMethods | Write | Crear, adjuntar, desvincular (`detach`) y verificar `customer=null` |
| Subscriptions | Write | Trial 30d, cambio en trial, upgrade prorrateo, `cancel_at_period_end`, cleanup |
| Subscription Schedules | Write | Downgrade `from_subscription`, `phases`, `release` y fallback `cancel` |
| Test Helpers → Test Clocks | Write | Crear, avanzar tiempo y eliminar Test Clocks |
| Checkout Sessions | Read/Write *(solo en IT-01 si `G-T-INTERACTIVE`)* | Flujo Checkout interactivo real |

**Prohibidos:** claves live (`sk_live_*`/`rk_live_*`), `Webhook endpoints: Write`, `Refunds: Write` (DEC-08), Payouts/Balance/Connect.  
**Retirada al cierre de E.9:** volver a quitar todos los permisos `Write` de la restricted key local (o rotarla/deshabilitarla).

---

## 5. Matriz completa de casos (aprobados previos vs pendientes + capa de evidencia)

**Regla anti-falso-PASS:** el runner (`evaluateCaseResult`) **nunca** marca `PASS` por un HTTP 200 de Stripe directo cuando el caso exige validar DrinkQuest (HTTP/backend/PostgreSQL/webhooks). Esos casos quedan en `STRIPE_OBSERVED_PENDING_DRINKQUEST_E2E` hasta comprobar IT-01 + PG + webhooks.

| Política | Casos | Fixture independiente | Capa Stripe directa | Capa integral DrinkQuest (HTTP/PG/webhooks) | Estado previo |
|----------|-------|-----------------------|---------------------|---------------------------------------------|---------------|
| Catálogo/Cuenta | `G-A` | N/A | Cuenta, 3 precios, 8 eventos webhook | N/A | **APROBADO** |
| TRIAL-01 | `E9-T01/T02` | `prior` + `trial-chg` | Trial 30d API sub | Confirmar `TRIAL` y `trialEndAt` en PG/API IT-01 | **Stripe APROBADO / E2E pendiente** |
| TRIAL-02 | `E9-T03..T08` | `interactive-checkout-it01` | Checkout tarjeta sin cobro inicial | POST Checkout IT-01 + webhook + PG `TRIAL` | Pendiente interactivo |
| TRIAL-03/04 | `E9-T09/T10` | `it01-bar-eligibility` | N/A | Bloqueo 2º trial + excepción admin en IT-01/PG | Pendiente E2E |
| TRIAL-05 | `E9-T11` | `trial-chg` | Cambio `EXPLORER→LEGEND` en trial sin reiniciar `trial_end` + cobro fin trial | Webhook + PG `LEGEND ACTIVE` sin reinicio | Pendiente |
| DEC-02 | `E9-C01..C03` | `upgrade-ok` | Upgrade `EXPLORER→LEGEND` `always_invoice` + `pending_if_incomplete` paid | PG/API sube a `LEGEND` tras pago confirmado | Pendiente |
| DEC-05 | `E9-C04` | `upgrade-fail` | Upgrade con `pm_card_chargeDeclined` falla y mantiene `EXPLORER` | PG/API conserva `EXPLORER` sin beneficios `LEGEND` | Pendiente |
| DEC-03 | `E9-D01/D02` | `downgrade-only` | Schedule `LEGEND→EXPLORER` + avance clock → `EXPLORER` al renovar sin crédito inmediato | PG mantiene `LEGEND` + `pendingPlan=EXPLORER`, cambia al renovar | Pendiente |
| DEC-03+04 | `E9-D03` | `downgrade-then-cancel` | Downgrade programado → `release` schedule → `cancel_at_period_end=true` → cierra al fin periodo | IT-01 `cancelSubscription` libera schedule, limpia `pendingPlan`, conserva periodo | Pendiente |
| DEC-04 | `E9-E01..E03` | `cancel-period-end` | Sin schedule → `cancel_at_period_end=true` → `canceled` al fin periodo | IT-01 mantiene acceso hasta `currentPeriodEnd` y revoca en `subscription.deleted` | Pendiente |
| TRIAL-06 | `E9-T12/T13` | `first-charge-fail` | Trial 30d con PM declinado → fin trial → `past_due`/`unpaid` | IT-01 **sin gracia** de 7d + recuperación tras pago válido | Pendiente |
| DEC-06 | `E9-T14/T15/F01..F04` | `renewal-grace` | Pagada → PM declinado → renovación `past_due` | IT-01 otorga **7d de gracia** (`DRINKQUEST_IT_CLOCK_OFFSET_MS`) y bloquea día 8 | Pendiente |
| DEC-07/08 | `E9-G01` | `bar-delete` | Activa con schedule → `release`/`cancel` + cancel inmediata sin reembolso | Eliminación BAR en IT-01 vía `SubscriptionProviderCancellationPort` | Pendiente |
| Webhooks | `E9-H01..H03` | `it01-webhook-http` | Eventos desde webhook E9 | Firma inválida→HTTP 400 (probado directo en runner), duplicados y orden en IT-01/PG | Pendiente E2E |
| Beneficios | `E9-B01/B06/G02/G03` | `it01-entitlements` | Sincro price/status | Protección de beneficios comerciales en API/PG IT-01 | Pendiente E2E |
| Limpieza | `E9-I01/CLEAN` | `all-run-fixtures` | Orden `schedule→sub→pm(detach+verify)→customer→clock`; `active_count=0`; históricos intactos | Webhooks DISABLED confirmados RO + restauración efectiva Render IT-01 | Pendiente |

---

## 6. Comando PowerShell agrupado (owner; no ejecutar desde Cursor)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend

# Variables de sesión (NO imprimir ni guardar en disco)
$env:RENDER_API_KEY = '<rnd_...>'
$env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_...>'
$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01 = (git rev-parse origin/integration/cloud-it).Trim()

# 1) Verificación RO previa al deploy (0 mutaciones)
.\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode predeploy-ro
if ($LASTEXITCODE -ne 0) { throw 'predeploy_ro_failed' }

# 2) Único deploy en IT-01 al nuevo SHA (IT-02 intacto, sin migrar ni respaldar)
$env:DRINKQUEST_IT_E9_10_DEPLOY_IT01_AUTHORIZED = '1'
.\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode deploy-it01-only
if ($LASTEXITCODE -ne 0) { throw 'deploy_it01_failed' }

# 3) Revalidación comercial definitiva (pausa manual habilitar SOLO webhook E9 -> runner -> cleanup -> pausa deshabilitar -> RO confirm)
$env:DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'
.\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode revalidation-execute

# Recuperación ante interrupción (solo si el paso 3 se interrumpió antes de cleanup):
# $env:DRINKQUEST_IT_STRIPE_E9_RESTORE='1'; $env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED='1'; $env:DRINKQUEST_IT_STRIPE_E9_EXECUTE='1'; $env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED='1'
# $env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID='<runId>'
# node .\tools\fase6-3-7e9-10-final-revalidation.mjs resume-cleanup

# 4) Al cerrar E.9 tras completar evidencia integral DrinkQuest: restauración efectiva Render IT-01
# $env:DRINKQUEST_IT_E9_10_RESTORE_RENDER_AUTHORIZED = '1'
# .\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode restore-render-it01
# + retirar permisos Write temporales de rk_test_... en Stripe Dashboard
```

---

## 7. GO / NO_GO por etapa

| Etapa | Veredicto |
|-------|-----------|
| Cierre `e42a2aec` (5/5 recursos, `active_count=0`) | **GO** (completado; no repetir cleanup) |
| Commit selectivo + push `integration/cloud-it` (sin force) | **GO** (autorizado y verificado offline/Jest/build) |
| Validaciones offline E.9.10 + regresiones backend | **GO** |
| Predeploy RO (`predeploy-ro`) por el owner | **GO** |
| Deploy único IT-01 (`deploy-it01-only`) por el owner | **GO** tras `predeploy-ro` PASS |
| Revalidación comercial (`revalidation-execute`) por el owner | **GO** tras revisar permisos `rk_test_` y deploy IT-01 live |
| Deploy / revalidación / mutaciones Stripe desde Cursor | **NO_GO** |
| Deploy IT-02 / variables Stripe en IT-02 / tocar `main`, prod o Android | **NO_GO** |
| Repetir migraciones, respaldos o rotación PG | **NO_GO** |
| Declarar E.9 cerrada o PASS DrinkQuest solo por HTTP 200 de Stripe | **NO_GO** |
