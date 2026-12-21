# FASE 6.3.7 E.9.10 — Publicación en `integration/cloud-it`, Deploy IT-01 y Revalidación Comercial Definitiva

**Estado:** E.9.12 autoriza publicación selectiva del fix Dahlia + tooling E.9 en `integration/cloud-it` y deploy exclusivo IT-01. SHA live previo IT-01: `1289dab5…`. **E.9 permanece abierta.** `sync-smoke` **no** se ejecuta hasta autorización posterior.  
**E.9.10.1:** corrección local de compatibilidad HTTP PowerShell 5.1 en tooling operativo (sin redeploy; SHA backend autorizado intacto).  
**E.9.10.2:** consolida BAR fixture IT-01 + Customer/Subscription/Test Clock Stripe (vínculo `metadata.barId` + webhook E9); evita duplicar Stripe-direct y luego DrinkQuest; auto-cleanup solo con `runId` exacto; pago efectivo de facturas en recuperación.  
**E.9 permanece abierta** hasta obtener evidencia funcional real completa (Stripe + HTTP/backend/PostgreSQL/webhooks DrinkQuest) y restauración efectiva final de Render + confirmación de webhooks deshabilitados.

---

## 0. E.9.10.1 — Compatibilidad HTTP PowerShell 5.1

**Causa raíz:** en `Invoke-RenderJson`, el parámetro estaba tipado como `[string]$BodyJson = $null`. En Windows PowerShell 5.1 esa asignación se coercióna a `''`. El guard `$null -eq $BodyJson` fallaba y el GET de `predeploy-ro` (env-vars / deploys) invocaba `Invoke-WebRequest -Body ''`, provocando `ProtocolViolationException`: «No se puede enviar contenido textual con este tipo de verbo» (línea 122 previa).

**Corrección:** helper `New-RenderWebRequestSplat` + `Invoke-WebRequest @splat`. `-Body` y `Content-Type` solo se añaden para `POST`/`PUT`/`PATCH` con contenido no vacío. `GET`/`HEAD`/`DELETE` nunca incluyen `-Body`. Mismo endurecimiento preventivo en `fase6-3-7e9-7-grouped-deploy.ps1` y `fase6-3-7e9-8-stripe-final.ps1`.

**SHA backend autorizado (sin cambio):** `1289dab5b4b593dee0918ce94a20a100dc755ebb`.

**Repetir predeploy-ro (owner; tras validar offline local):**

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
.\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode offline
$env:RENDER_API_KEY = '<rnd_...>'
$env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_...>'
.\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode predeploy-ro
```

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
| Webhooks | `E9-H01..H03` | `it01-webhook-http` | Eventos desde webhook E9 | Sin firma y firma inválida → HTTP 200 `{received:false}` (`E9-H01a/b`, automatizado); firma HMAC válida + dedup `StripeWebhookEvent` (`E9-H02`, automatizado si `DQ_IT_STRIPE_WEBHOOK_SECRET`); fuera de orden (`E9-H03`, E2E) | Pendiente E2E |
| Beneficios | `E9-B01/B06/G02/G03` | `it01-entitlements` | Sincro price/status | `GET /api/v1/bars/me` + `GET /api/v1/bars/me/access` + admin deletion audits/jobs automatizados si `DQ_IT01_BAR_TOKEN`/`DQ_IT01_ADMIN_TOKEN` | Pendiente E2E |
| Limpieza | `E9-I01/CLEAN` | `all-run-fixtures` | Orden `schedule→sub→pm(detach+verify)→customer→clock`; `active_count=0`; históricos intactos; auto `resume-cleanup` ante fallo | Webhooks DISABLED confirmados RO (incluso tras fallo) + restauración efectiva Render IT-01 al cierre | Pendiente |

### 5.1 Hallazgos corregidos offline pre-ejecución (solo tooling local, 0 cambios en `src/`, 0 redeploys)

1. **Contrato HTTP de `POST /api/v1/webhooks/stripe` (`stripe-webhook.controller.ts`):** usa `@HttpCode(200)` y devuelve `{ "received": false }` cuando falta `stripe-signature` o la firma es inválida (no HTTP 400). El runner previo habría fallado falsamente en `E9-H01`. Corregido con `isWebhookRejectedResponse` + cobertura de `E9-H01a` (sin firma), `E9-H01b` (firma inválida) y `E9-H02` (HMAC válido + duplicado idempotente si el owner provee `DQ_IT_STRIPE_WEBHOOK_SECRET` en memoria).
2. **Compatibilidad Stripe API `2026-06-24.dahlia` (`current_period_end`):** en versiones recientes `current_period_end` puede viajar en `items.data[0].current_period_end` en lugar de la raíz de `Subscription`. Corregido con `resolveSubPeriodEnd` tanto en `fase6-3-7e9-10-final-revalidation.mjs` como en `scheduleDowngrade` de `fase6-3-7e9-stripe-live-runner.mjs`.
3. **Recuperación `E9-T13` + pruebas HTTP opcionales DrinkQuest:** `first-charge-fail` ahora adjunta `pm_card_visa` como recuperación (`E9-T13`) y registra el PM nuevo en el manifiesto; si se aportan `DQ_IT01_BAR_TOKEN` / `DQ_IT01_ADMIN_TOKEN`, el runner consulta directamente los endpoints reales de IT-01 (`/bars/me`, `/bars/me/access`, `/admin/account-deletion/*`).
4. **Resiliencia ante fallo en `fase6-3-7e9-10-it01-deploy-and-run.ps1`:** si `execute-final` falla a mitad, el script detecta el manifiesto `e9.10` más reciente y dispara automáticamente `resume-cleanup`; en `finally` **siempre** pausa para deshabilitar `we_1UnKJO3bZf7cqrTsyCD5SQdC`, confirma RO que ambos webhooks están `DISABLED` y limpia las credenciales temporales en memoria.

---

## 5.2 E.9.10.2 — Consolidación integral (sin redeploy)

**Idea:** un fixture por caso = BAR IT-01 + Customer/Subscription/Test Clock Stripe con `metadata.barId`. El webhook E9 aplica el estado; el runner valida **Stripe + `GET /bars/me/access`** en la misma transición. No se re-ejecutan `G-A` / `E9-T01/T02` (evidencia Stripe previa preservada como `STRIPE_DIRECT_PRIOR`).

**Auto-cleanup:** solo con `E9_10_RUN_ID` exacto de la ejecución actual (+ marcador `E9_10_RUN_ID.txt`). Nunca se selecciona un manifiesto por ser el más reciente.

**Recuperación de pago (E9-T13):** adjunta PM válido + `POST /v1/invoices/:id/pay` + confirma acceso recuperado (no solo swap de PM). Requiere **Invoices:Write**.

**Limitaciones sin tocar `src/` / backend desplegado:**

| ID | Bloquea | Workaround |
|----|---------|------------|
| LIM-EMAIL-VERIFY | Checkout/sync/cancel vía JWT | OTP en ventana única o `DQ_IT01_VERIFY_TOKEN` |
| LIM-NO-EXTERNAL-CUSTOMER-INJECT | sync sin customer local | Webhook E9 + `metadata.barId` (ventana ENABLED) |
| LIM-APP-CLOCK-DAY8 | E9-T15/F03 día 8 | 1 env/redeploy IT-01 justificado, o espera real |
| LIM-ADMIN-SEED | E9-T10 | `DQ_IT01_ADMIN_TOKEN` |
| LIM-CHECKOUT-HOSTED | TRIAL-02 sin UI | Una sola ventana manual de `checkoutUrl` |

## 5.3 E.9.10.3 — Aislamiento de autorizaciones por etapa y estados reales (sin tocar `src/`)

**Causas raíz corregidas:**
1. `Invoke-StripeWebhooksDisabledCheck` invocaba `fase6-3-7e9-stripe-credentials.mjs check` heredando los gates de escritura del proceso padre (`DRINKQUEST_IT_STRIPE_E9_EXECUTE=1`, `DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED=1`), disparando legítimamente `credentials_check_must_not_execute_mutations`.
2. En `revalidation-execute`, `$runFailed` solo se activaba en `STEP=3`; al abortar en `STEP=1`, el `finally` evaluaba `if (-not $runFailed)` como verdadero y emitía un falso `E9_10_2_REVALIDATION_EXECUTE=DONE`.

**Corrección aplicada:**
- `Invoke-WithStageEnv` + `Get-ProcessEnvSnapshot` / `Restore-ProcessEnvSnapshot`: retira `$WriteGateVars` al entrar a `revalidation-execute` (entorno por defecto RO) y aplica transiciones aisladas **`RO (STEP 1) → EXECUTE (STEP 3) → CLEANUP (solo si falla y con runId exacto) → RO (STEP 4)`**, sin debilitar las guardas de `fase6-3-7e9-stripe-credentials.mjs`.
- Handoff determinista del `runId` exacto vía archivo efímero `DRINKQUEST_IT_E9_10_RUN_ID_FILE` + verificación contra `E9_10_RUN_ID.txt` (nunca selecciona "el manifiesto más reciente", y conserva `stdin.isTTY` para la pausa interactiva de Checkout).
- Máquina de estados real (`ABORTED`, `FAILED`, `COMPLETED_WITH_PENDING`, `PASS`), propagación exacta de `$LASTEXITCODE`, emisión de `DONE` **exclusivamente** en `PASS` / `COMPLETED_WITH_PENDING`, y `Clear-E910Auth` garantizado en `finally`.

## 5.4 E.9.10.4 — Fixtures BAR + aislamiento del success stream (run `5cafc113`)

**Evidencia run real `5cafc113` (sin operaciones externas en E.9.10.4):**
- `manifest.json`: `status=failed`, `meta.lastError=fixture_email_invalid`, **`resources=[]`** → **0 recursos Stripe pendientes** (no hay cleanup residual por runId).
- Avance confirmado hasta STEP=3; H01a/H01b/H02 PASS; fallo al generar email BAR.

**Causas raíz:**
1. `fixture_email_invalid`: el slot `bar.${slot}` producía `e9.<runId>.bar.<slot>@it.drinkquest.invalid` (3 segmentos). La guarda `isFixtureEmail` exige exactamente **2** segmentos tras `e9.` (`/^e9\.[a-z0-9-]+\.[a-z0-9-]+@it\.drinkquest\.invalid$/`). **No se debilitó la regex**; se sanitiza el slot a `bar-<slot>` vía `normalizeFixtureSlot` / `buildBarFixtureEmail`.
2. `PropertyNotFoundStrict` en `$outcome.ExitCode`: Node/`Write-Output` contaminaban el success stream de `Invoke-E910RevalidationFlow` bajo `Set-StrictMode`; además `.PSObject.Properties.Name` lanza StrictMode al enumerar.

**Corrección aplicada (solo `tools/` + docs; `src/` intacto):**
- `buildBarFixtureEmail` / `buildBarRegisterPayload` / `runFixturePreflight` + modo `preflight-fixtures`.
- STEP **1b** `FixturePreflightAction` **antes** de habilitar webhook / crear recursos.
- `Select-E910RevalidationOutcome` + `Invoke-NodeHostOnly` + retorno unario `,@(pscustomobject)`; indexación StrictMode-safe `Properties['ExitCode']`.
- Offline ampliado: contaminación de stream, preflight abort, SimFlow con logs, PS 5.1 parse OK.

**BLOCKED (seguro; no se bypass):**
- Checkout/cancel/sync DQ sin OTP verify-email (`DQ_IT01_VERIFY_TOKEN`).
- Inyectar `stripeCustomerId` externo sin webhook `metadata.barId`.
- App-clock día 8 sin env Render autorizado.

## 5.5 E.9.10.5 — PaymentMethods + handoff runId (run `f09596dd`)

**Causas raíz:**
1. `PM_FAIL=pm_card_chargeDeclined` no se puede adjuntar a un Customer ([docs Stripe testing](https://docs.stripe.com/testing)): el 402/`card_declined` ocurría en **attach** (prep), no en el cobro comercial de upgrade-fail. Correcto: `pm_card_chargeCustomerFail`.
2. Con `$ErrorActionPreference=Stop`, stderr de Node (`console.error`) en el pipeline `2>&1` abortaba `Invoke-NodeHostOnly` **antes** de devolver `$LASTEXITCODE`; el orquestador saltaba al `catch` sin leer el handoff → `run_id=none` y **sin** `AUTO_RESUME_CLEANUP` pese a `E9_10_RUN_ID=f09596dd` en stdout.

**Inventario residual local `f09596dd` (NO declarar CLEAN; 0 ops Stripe desde Cursor):**

| Slot | Recursos (deletedAt=null) |
|------|---------------------------|
| trial-chg | clock `clock_1UnoAC…`, cus `cus_VpT6ICkC3oufCb`, pm `pm_1UnoAD…`, sub `sub_1UnoAD…` (trialing), bar `fbcc12d5-…` |
| upgrade-ok | clock `clock_1UnoDc…`, cus `cus_VpT9vaSafchXNW`, pm `pm_1UnoDc…`, sub `sub_1UnoDd…` (active), bar `283b47d6-…` |
| upgrade-fail | clock `clock_1UnoIt…`, cus `cus_VpTF9nKPO4jbbV`, pm `pm_1UnoIu…`, sub `sub_1UnoIv…` (active/EXPLORER prep), bar `e855be08-…` |
| Total | **15** recursos activos en manifiesto; evidencias parciales T11 + C01..C03 = `STRIPE_OBSERVED_PENDING_DRINKQUEST_E2E` (no PASS integral) |

**Comando recuperación exacta (owner; RO diagnose → cleanup selectivo → verify):**

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
$runId = 'f09596dd'

# A) Diagnóstico RO local (0 red Stripe)
Get-Content "..\backups\fase6-3-7e9-runs\$runId\manifest.json" -Raw | ConvertFrom-Json |
  Select-Object runId, status, @{n='active';e={ @($_.resources | ? { -not $_.deletedAt }).Count }}
Get-Content "..\backups\fase6-3-7e9-runs\$runId\E9_10_RUN_ID.txt"

# B) Cleanup SOLO runId exacto (requiere rk_test_ + gates; NO "más reciente")
$env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_...>'
$env:DRINKQUEST_IT_STRIPE_E9_RESTORE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID = $runId
$env:E9_10_RUN_ID = $runId
node .\tools\fase6-3-7e9-10-2-integral.mjs resume-cleanup

# C) Verificar residual post-cleanup (manifiesto local)
$m = Get-Content "..\backups\fase6-3-7e9-runs\$runId\manifest.json" -Raw | ConvertFrom-Json
@($m.resources | Where-Object { -not $_.deletedAt -and $_.type -notin @('bar_fixture','checkout_session') }) |
  Select-Object type, id, slot
# Esperado Stripe-activo: 0. bar_fixture puede permanecer (no es recurso Stripe).

# D) Confirmar webhooks DISABLED (RO)
$env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK = '1'
$env:DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED = '1'
# (sin EXECUTE/MUTATE) node tools/fase6-3-7e9-stripe-credentials.mjs check
```

**NO_GO nueva ejecución integral** hasta cleanup `f09596dd` verificado (active Stripe = 0).

## 5.6 E.9.10.6 — Fixtures BAR residuales `f09596dd` (post resume-cleanup)

**Inventario local actualizado (tras cleaned=12 remaining=3):**

| Estado | Count | Detalle |
|--------|------:|---------|
| Stripe reconciliados (`deletedAt` set) | 12 | 3 clocks + 3 cus + 3 pm (detached) + 3 subs |
| Activos | **3** | **solo** `bar_fixture` |

| Slot | barId | email fixture | ownerUserId |
|------|-------|---------------|-------------|
| trial-chg | `fbcc12d5-2db1-4080-b5ee-e6fe0f008dd6` | `e9.f09596dd.bar-trial-chg@it.drinkquest.invalid` | `f61badda-…` |
| upgrade-ok | `283b47d6-3389-455c-b042-aacb928a2f7f` | `e9.f09596dd.bar-upgrade-ok@it.drinkquest.invalid` | `f58c8848-…` |
| upgrade-fail | `e855be08-345f-4d49-b0f8-72de9e56c712` | `e9.f09596dd.bar-upgrade-fail@it.drinkquest.invalid` | `e30788ed-…` |

Mecanismo autorizado (fases 2.2 / 5D): `POST /api/v1/users/me/delete` + password del titular (reconstruida, no almacenada ni impresa). Si PG aún tiene `stripeSubscriptionId` → **409** `BAR_DELETION_REQUIRES_ASSISTANCE` (no SQL).

**Comando owner (verificación RO + cleanup BAR exclusivo):**

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
$runId = 'f09596dd'
$env:E9_10_RUN_ID = $runId
$env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID = $runId

# 0) Inventario local (0 red)
node .\tools\fase6-3-7e9-10-2-integral.mjs inventory-residual

# 1) Stripe RO: cus/sub ausentes; PM detached; clocks 404
$env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_...>'
node .\tools\fase6-3-7e9-10-2-integral.mjs verify-stripe-residual-ro
# Esperado: E9_10_2_STRIPE_RESIDUAL_RO=PASS

# 2) Cleanup BAR (solo fixtures del runId; password determinista, no se imprime)
$env:DRINKQUEST_IT_E9_10_CLEANUP_BAR_FIXTURES = '1'
# $env:DQ_IT01_BASE_URL = 'https://drinkquest-api-integration-test.onrender.com'  # default IT-01
node .\tools\fase6-3-7e9-10-2-integral.mjs cleanup-bar-fixtures

# Si BLOCKED_409_STRIPE_LINKED (E.9.18.7: SIN bypass; ver docs/FASE6_3_7E9_18_7_*.md):
#   a) La sub Stripe del run debe seguir consultable y en estado canceled (verify-stripe-residual-ro).
#      Un 404 (p. ej. Test Clock ya eliminado) NO es verificable: el backend sigue bloqueando.
#   b) Si es verificable, re-ejecutar cleanup-bar-fixtures (sin cambiar configuración ni flags).
#   c) Si no lo es: documentar el bloqueo y tramitar cierre asistido
#      (POST /users/me/bar-deletion-assistance-request + ADMIN). Sin SQL, sin desactivar protecciones.

# 3) Confirmar remaining bars=0
node .\tools\fase6-3-7e9-10-2-integral.mjs inventory-residual
Remove-Item Env:DQ_IT_STRIPE_SECRET_KEY, Env:DRINKQUEST_IT_E9_10_CLEANUP_BAR_FIXTURES, Env:E9_10_RUN_ID, Env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID -ErrorAction SilentlyContinue
```

Automatización futura: `execute-integral` con cleanup llama `cleanupBarFixturesFromManifest` si `DRINKQUEST_IT_E9_10_CLEANUP_BAR_FIXTURES` ≠ `0` (default on). `resume-cleanup` solo si el flag está explícitamente en `1`.

Evidencias parciales T11/C01..C03 **no** se declaran PASS integral.

## 5.7 E.9.10.7.1 — Reconciliación RO + cleanup BAR (`d71e9a1d`)

**Evidencia owner (Stripe RO):** verify PASS (39 checks) + 2 schedules `released` (GET adicional) → 41 recursos no operativos. Subs `canceled`; schedules `released`/`subscription=null`. **No re-cancelar.**

**Código (tools only):**
- `verify-stripe-residual-ro` incluye `subscription_schedule` (`released`/`canceled` = no operativo).
- `reconcile-stripe-manifest-ro`: marca `deletedAt` + `cleanupDisposition` (`canceled`/`released`); `physicallyDeleted=false` salvo 404.
- `cleanup-bar-fixtures`: reintentos 429 + `Retry-After`; solo marca BAR si `deleted:true` en respuesta.

**Comando agrupado owner (0 mutaciones Stripe de cancel; no repetir integral):**

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
$runId='d71e9a1d'
$env:E9_10_RUN_ID=$runId
$env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID=$runId
$env:DQ_IT_STRIPE_SECRET_KEY='<rk_test_...>'

node .\tools\fase6-3-7e9-10-2-integral.mjs inventory-residual
node .\tools\fase6-3-7e9-10-2-integral.mjs verify-stripe-residual-ro

$env:DRINKQUEST_IT_E9_10_RECONCILE_MANIFEST='1'
node .\tools\fase6-3-7e9-10-2-integral.mjs reconcile-stripe-manifest-ro
# Esperado: stripeActiveCount=0 (5 refs reconciliadas; physicallyDeleted=false en canceled/released)

$env:DRINKQUEST_IT_E9_10_CLEANUP_BAR_FIXTURES='1'
node .\tools\fase6-3-7e9-10-2-integral.mjs cleanup-bar-fixtures
# 429: el runner espera Retry-After / backoff (máx. 4 intentos/llamada). Re-ejecutar si THROTTLED_429.

node .\tools\fase6-3-7e9-10-2-integral.mjs inventory-residual
# Meta: activeTotal=0
```

Preservar `e9-10-2-integral-results.json` del run. Webhooks DISABLED. No repetir pruebas integrales.

## 5.8 E.9.11 — Diagnóstico sync Stripe→DrinkQuest (`d71e9a1d`) — solo lectura

**Alcance:** diagnóstico; sin `src/`, deploy, commit, Stripe/Render desde Cursor, ni fixtures nuevos. Webhooks permanecen DISABLED. SHA IT-01 `1289dab5…` / IT-02 `5fd345f7…` intactos. Cleanup posterior owner: `activeTotal=0`.

### Evidencia demostrada (results JSON)

Fuente: `backups/fase6-3-7e9-runs/d71e9a1d/e9-10-2-integral-results.json`.

| Caso | Stripe observado | `/bars/me/access` final | Resultado runner |
|------|------------------|-------------------------|------------------|
| H01a/b, H02 | N/A (probes) | N/A | **PASS** (preservar) |
| T11 | `afterStatus=active`, trial_end preservado | `TRIAL`/`EXPLORER`, `subscriptionActive=true` | `STRIPE_OBSERVED_PENDING_DRINKQUEST_E2E` |
| C01..C03 | upgrade Stripe OK (vía `stripeVerified`) | `TRIAL`/`EXPLORER` | pendiente DQ |
| C04 | `upgradeHttp=200`, `declineAtUpgrade=false`, price sin cambio LEGEND | `TRIAL`/`EXPLORER` | **PASS falso** |
| F01/F02/F04 | `subStatus=past_due` | `TRIAL`/`EXPLORER`, `subscriptionActive=true` | **PASS falso** |
| D/E/T12/G01 | Stripe avanzó según slot | siempre `TRIAL`/`EXPLORER` baseline | pendiente DQ |

Patrón único: access = trial local de registro BAR (`createTrialSubscription` → `TRIAL`+`EXPLORER`+~30d wall-clock), no estado post-webhook.

### Causas raíz demostradas (runner + estado inicial local)

1. **Link wait acepta el trial local** (`fase6-3-7e9-10-2-integral.mjs` ~1781–1790): predicado `TRIAL|ACTIVE|PAST_DUE|plan===spec.plan` satisfecho en ~0–150 ms sin exigir `stripeCustomerId`/`ACTIVE`/`plan` post-sync.
2. **T11 mid** (~1432–1436): `TRIAL && (LEGEND||EXPLORER)` → `EXPLORER` baseline pasa (`waitedMs:132`).
3. **C04 / F01 predicados insuficientes** (~1726; keep-EXPLORER / `PAST_DUE||subscriptionActive`): el trial local tiene `subscriptionActive=true` y `plan=EXPLORER` → PASS sin sync.
4. **Varios `await pollAccess(...)` ignoran `.ok`** (p.ej. C01 ~1461, F01 ~1708): el flujo Stripe sigue aunque DrinkQuest no alcanzó el estado previo.
5. **Registro BAR crea TRIAL local** (`bar-subscription.service.ts` `createTrialSubscription`): `/bars/me/access` “comercialmente OK” antes de cualquier evento Stripe.

### Hipótesis pendientes (no demostradas sin RO Dashboard/logs)

| ID | Hipótesis | Por qué aún pendiente |
|----|-----------|------------------------|
| H-WH-1 | Endpoint E9 sin entregas / deshabilitado en ventana | No hay export de deliveries en artefacto local |
| H-WH-2 | HTTP 200 con skip (orphan / ownership / pin / stale watermark) | Requiere logs IT-01 `stripe_subscription_orphan` / `stripe_ownership_rejected` / `stripe_subscription_pin_skip` |
| H-WH-3 | Handler failed → 200 + `markFailed` (controller ~94–105) | Requiere `stripe_webhook_handler_failed` en logs |
| H-API-1 | `invoice.subscription` nulo bajo API `2026-06-24.dahlia` → no-op en `invoice.paid`/`payment_failed` | Afectaría sobre todo F01/`markPastDue`; T11/C01 usan `customer.subscription.*` |
| H-CLK-1 | Test Clock ≠ `resolveAppNow` | Explica día-8 (LIM-APP-CLOCK); **no** explica plan/status congelados en TRIAL |

Backend de sync (`applyStripeSubscription`, `mapStripeStatus`, entitlements/gracia) es coherente **si** llega un evento aplicable con `metadata.barId`; no se demuestra defecto de mapping con la evidencia actual.

### Clasificación

| Capa | Veredicto |
|------|-----------|
| Runner (predicados / link / ignore `.ok`) | **Defecto demostrado** |
| Estado inicial local TRIAL sin Stripe IDs | **Diseño + interacción fixture** (enmascara fallos) |
| Webhook delivery / apply en IT-01 | **Hipótesis** (H-WH-*) |
| Dahlia invoice parent | **Hipótesis** (H-API-1) |
| Config precios/env IT-01 | No evidenciado como causa del freeze TRIAL |
| Caché access | No evidenciado (polls repetidos; misma respuesta baseline) |

### Corrección mínima propuesta (no aplicar en E.9.11)

1. **tools only:** endurecer link: exigir post-sync (`status` acorde a Stripe inicial + plan; idealmente campo/IDs Stripe o ausencia de trial local “huérfano”); fallar si `.ok===false`.
2. **tools only:** T11 mid → solo `LEGEND`; C04 → exigir intento de upgrade fallido en Stripe **y** DQ sin LEGEND **tras** haber confirmado link ACTIVE; F01 → exigir `PAST_DUE` (o gracia explícita), **prohibir** `subscriptionActive` solo en TRIAL baseline.
3. Owner RO: deliveries webhook `we_1UnKJO…` en ventana del run + logs IT-01 (orphan/failed).
4. Solo si H-API-1 se confirma: patch mínimo invoice parent + redeploy IT-01.

### Revalidación selectiva (sin repetir H01/H02 / G-A / T01-T02)

Tras fix runner (+ RO webhook): re-ejecutar solo slots linked T11, C01, C04, F01 (y D/E/T12 si link queda verde). No redeploy IT-01 salvo bug backend confirmado o app-clock día 8 autorizado.

### Consultas RO owner (histórico d71e9a1d; 0 mutación)

```text
# Stripe Dashboard → Developers → Webhooks → we_1UnKJO3bZf7cqrTsyCD5SQdC
# Filtrar created ≈ 2026-12-17 23:50Z .. 2026-12-18 00:35Z
# Por cada sub del manifiesto: deliveries de customer.subscription.created|updated,
# invoice.paid|payment_failed; anotar HTTP status + response body received/true vs error.

# Render IT-01 logs (misma ventana):
# stripe_subscription_orphan | stripe_ownership_rejected | stripe_subscription_pin_skip
# stripe_webhook_handler_failed | stripe_webhook_dedup_skip
```

### GO / NO_GO

| Pregunta | Veredicto |
|----------|-----------|
| ¿Cerrar E.9 / declarar sync comercial OK? | **NO_GO** |
| ¿PASS C04 / F01 del run d71e9a1d? | **Invalidar** (predicados) |
| ¿Preservar H01/H02? | **GO** |
| ¿Redeploy IT-01 ahora? | **NO_GO** (indeterminado hasta RO; runner fix no requiere deploy) |
| ¿Nueva integral completa ahora? | **NO_GO** hasta predicados corregidos + RO webhook |

## 5.9 E.9.11.1 — Auditoría RO webhooks + corrección offline del runner

**Hecho (tools/docs only; `src/` intacto):**
- Predicados estrictos en `fase6-3-7e9-10-2-sync-predicates.mjs` + integral.
- Link exige access alineado a Stripe (`ACTIVE` o `TRIAL` con `trialEndsAt` = `trial_end` Stripe al segundo).
- T11 mid solo `LEGEND`; C01 exige upgrade+LEGEND ACTIVE; C04 vínculo ACTIVE + decline/incomplete + EXPLORER ACTIVE; F01 exige `PAST_DUE` + gracia (no `subscriptionActive` solo).
- `pollAccess.ok` obligatorio vía `requirePollOk`.
- Slot `sync-smoke` + modo `execute-selective` + alias `DRINKQUEST_IT_E9_10_SELECT_SLOTS`.
- Modo `audit-webhook-history-ro` (Events API RO; deliveries → Dashboard).
- Invalidaciones: `backups/fase6-3-7e9-runs/d71e9a1d/e9-11-1-pass-invalidations.json`.
- PS1: `Invoke-NodeHostOnly` stream en tiempo real sin buffer completo (`stream_node_output=1`).

### Comando RO agrupado (owner; 0 mutación; no reenviar eventos)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
$runId = 'd71e9a1d'
$env:E9_10_RUN_ID = $runId
$env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID = $runId
$env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_...>'   # Events:Read + Customers/Subscriptions Read

# 0) Offline local (0 red) — predicados + anti falso PASS
node .\tools\fase6-3-7e9-10-2-integral.mjs offline
.\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode offline

# 1) Inventario residual (debe activeTotal=0)
node .\tools\fase6-3-7e9-10-2-integral.mjs inventory-residual

# 2) Auditoría histórica Events API (solo fixtures del manifiesto d71e9a1d)
node .\tools\fase6-3-7e9-10-2-integral.mjs audit-webhook-history-ro
# Escribe: backups/fase6-3-7e9-runs/d71e9a1d/e9-11-1-webhook-history-ro.json
# Incluye: event.id, type, customer, subscription, metadata.barId, compat invoice Dahlia

# 3) Dashboard (obligatorio: API no expone HTTP de cada delivery)
# Developers → Webhooks → we_1UnKJO3bZf7cqrTsyCD5SQdC
# Ventana ≈ createdAt..updatedAt del manifiesto (±2 min)
# Por cada event.id del JSON: Delivery attempts → HTTP + body; NO resend

# 4) Render IT-01 logs (misma ventana) buscar:
# stripe_subscription_orphan | stripe_ownership_rejected | stripe_subscription_pin_skip
# stripe_webhook_handler_failed | stripe_webhook_dedup_skip
# Diferenciar H02 sintético (evt_e9102_* / ausente en Events RO) vs entregas reales Stripe

Remove-Item Env:DQ_IT_STRIPE_SECRET_KEY, Env:E9_10_RUN_ID, Env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID -ErrorAction SilentlyContinue
```

### Plan de prueba mínima (tras RO; owner; no integral completa)

```powershell
# 1) Solo sync-smoke (1 fixture: link ACTIVE + upgrade LEGEND)
$env:DRINKQUEST_IT_E9_10_SELECT_SLOTS = 'sync-smoke'
$env:DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED = '1'
$env:DRINKQUEST_IT_E9_10_INTEGRAL_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'
# Webhook E9 ENABLED solo en la ventana; H01/H02 se omiten por defecto en selectivo
node .\tools\fase6-3-7e9-10-2-integral.mjs execute-selective
# cleanup del runId exacto si falla: resume-cleanup + cleanup-bar-fixtures

# 2) Si sync-smoke PASS → core: t11,c01,c04,f01
# $env:DRINKQUEST_IT_E9_10_SELECT_SLOTS = 'trial-chg,upgrade-ok,upgrade-fail,renewal-grace'
# (o alias core-sync que incluye sync-smoke)
```

### Hipótesis tras tooling

| ID | Estado |
|----|--------|
| Runner falsos PASS / link débil | **Confirmado y corregido offline** |
| H-WH-* (delivery/apply) | **Pendiente** RO owner (§ comando arriba) |
| H-API-1 invoice Dahlia | **Pendiente** samples en `invoiceSubscriptionCompat` del audit RO |
| Cambio `src/` / redeploy IT-01 | **NO_GO** hasta H-WH/H-API confirmados |

## 5.10 E.9.11.2 — Dahlia invoice.subscription + sync (diagnóstico; sin `src/`)

**Evidencia RO:** `backups/fase6-3-7e9-runs/d71e9a1d/e9-11-1-webhook-history-ro.json` — 56 eventos; **17/17** facturas `nestedOnly=true`, `compatibleWithLegacyHandler=false`.

### Causa raíz confirmada (H-API-1)

En `stripe-webhook.controller.ts` **178–195**:

```ts
if (invoice.subscription) { ... retrieve ... markPastDue / applyStripeSubscription }
```

Bajo API webhook `2026-06-24.dahlia`, `invoice.subscription` está ausente; el id vive en `invoice.parent.subscription_details.subscription`.

**Efecto demostrado por código + RO:** `invoice.paid` e `invoice.payment_failed` hacen **no-op silencioso** (no throw) → `dedup.markProcessed` → HTTP **200** `{received:true}` **sin** tocar PostgreSQL. No es evidencia de sync.

Única referencia backend a `invoice.subscription`: esas dos ramas del controller (tests actuales solo cubren top-level).

### Por qué TRIAL/EXPLORER no se explica solo con Dahlia

| Tipo (d71e9a1d) | Count | Path handler | ¿Afectado por Dahlia? |
|-----------------|------:|--------------|------------------------|
| `customer.subscription.created` | 9 | `applyStripeSubscription(sub)` | **No** (objeto = Subscription) |
| `customer.subscription.updated` | 21 | idem | **No** |
| `customer.subscription.deleted` | 9 | idem | **No** |
| `invoice.paid` | 14 | rama `invoice.subscription` | **Sí → no-op** |
| `invoice.payment_failed` | 3 | idem → `markPastDue` | **Sí → no-op** |

Los 9×`created` + 21×`updated` traen `metadata.barId` = bar fixture (**0** sin metadata). Ownership/pin/watermark son coherentes **si el evento llega** a IT-01.

El freeze TRIAL/EXPLORER (access nunca pasó a ACTIVE/LEGEND/PAST_DUE) implica que **`customer.subscription.*` tampoco aplicó** → **H-WH-1/2/3 pendiente** (entrega Dashboard / orphan-log / handler_failed). `pending_webhooks=0` en Events API es **ambiguo** (entregado OK **o** endpoint deshabilitado sin cola).

`markPastDue` vía invoice no pudo contribuir a F01; aun así un `subscription.updated` a `past_due` debería haber bastado vía `applyStripeSubscription` — refuerza gap de entrega/apply, no solo Dahlia.

### Ownership / dedup / watermark (sin defecto Dahlia adicional)

- Dedup: skip → 200 + log `stripe_webhook_dedup_skip`.
- Handler catch → 200 + `markFailed` (reentrega posible).
- Orphan: `resolveOwnedSubscription` sin barId verificable → return null, sin throw (200 processed si no hay error).
- Pin SEC-7A-21: sub distinta a local sin `allowSubscriptionReplace` → skip (created inicial con `stripeSubscriptionId` null no pin-bloquea).
- Watermark Redis: descarta solo eventos **más viejos** tras uno aplicado.

### Corrección mínima — **aplicada en E.9.11.3** (autorización expresa; sin deploy)

1. `resolveInvoiceSubscriptionId` en `stripe-ownership.util.ts` (legacy + Dahlia; string/objeto).
2. `stripe-webhook.controller.ts` `invoice.paid` / `invoice.payment_failed` usan el resolver; si null → log `stripe_invoice_subscription_missing` (sin apply silencioso).
3. Tests: util + controller (legacy, Dahlia, sin sub).
4. **Deploy IT-01:** esperar autorización expresa de publicación.
5. Post-deploy: `execute-selective` `sync-smoke` (no integral). Investigación `customer.subscription.*` sigue abierta.

### Eventos Dashboard (owner; NO resend)

Endpoint: `we_1UnKJO3bZf7cqrTsyCD5SQdC`. Ventana: `2026-12-17T23:54:10Z` … `2026-12-18T01:17:08Z`.

| Slot | Revisar (created / updated clave / invoice) |
|------|---------------------------------------------|
| trial-chg | `evt_1UnoXC…QAVt8iF7` / `evt_1UnoXK…lLgQ0SvV` / paid `evt_1UnoXO…TPsI1qOg` |
| upgrade-ok | `evt_1Unoae…04aiSD5I` / `evt_1Unocg…SyANO07f` / paid `evt_1Unocg…uiu54d7K` |
| renewal-grace | `evt_1Unoz2…qw1TPYOW` / `evt_1Unp1A…dJBtMBqq` / **fail** `evt_1Unp1E…mrihgKXH` |
| first-charge-fail | `evt_1UnosX…b0RSYhmz` / `evt_1Unovo…HfvF8JRo` / **fail** `evt_1Unosl…5ZVXrB31` |

Por cada uno: Delivery attempts → HTTP, body, retries. **200 ≠ PG aplicado.**

### Filtros Render IT-01 (misma ventana)

```
stripe_subscription_orphan
stripe_ownership_rejected
stripe_subscription_pin_skip
stripe_webhook_handler_failed
stripe_webhook_dedup_skip
```

Correlacionar `eventId` / `subscriptionId` / `barId` de la tabla.

### sync-smoke (post-fix + deploy autorizado)

```powershell
$env:DRINKQUEST_IT_E9_10_SELECT_SLOTS='sync-smoke'
# gates + webhook ENABLED solo en ventana
node .\tools\fase6-3-7e9-10-2-integral.mjs execute-selective
# PASS solo si access ACTIVE→LEGEND (no trial local)
```

### GO / NO_GO E.9.11.2

| | |
|--|--|
| Defecto Dahlia invoice confirmado | **Sí** |
| Explica solo el freeze TRIAL | **No** (faltan deliveries `subscription.*`) |
| Modificar `src/` ahora | **NO_GO** hasta autorización expresa |
| Deploy IT-01 ahora | **NO_GO** |
| Owner Dashboard + logs IT-01 | **GO** |
| Tras auth: patch + tests + sync-smoke | **GO** condicionado |

## 5.11 E.9.11.4 — Auditoría RO Render IT-01 + entregas cero en Stripe (`d71e9a1d`)

**Evidencia confirmada por owner (Stripe Dashboard):**
- Endpoint `DrinkQuest Integration E9` (`we_1UnKJO3bZf7cqrTsyCD5SQdC`): `disabled`, resumen semanal **0 entregas / 0 fallos**, historial de entregas vacío.
- Evento `evt_1UnoXK3bZf7cqrTslLgQ0SvV` (`trial-chg`, `trialing→active`, LEGEND 1500 MXN/mes, `metadata.barId` válido) sí existe en Stripe; DrinkQuest permaneció en `TRIAL/EXPLORER`.

### Diagnóstico consolidado (confirmado vs hipótesis)

**Confirmado:**
1. **Stripe nunca intentó entregar** ninguno de los 56 eventos de `d71e9a1d` a `we_1UnKJO3bZf7cqrTsyCD5SQdC` (cualquier intento, incluso 4xx/5xx/timeout, queda registrado en Event Deliveries / fallos). Eso explica por qué `customer.subscription.created|updated` no actualizaron PostgreSQL.
2. **Gap en la secuencia de habilitación del tooling (`fase6-3-7e9-10-it01-deploy-and-run.ps1` líneas 559–565 y 1423–1429):** STEP 1 y STEP 4 verifican por API RO que el webhook esté `disabled`, pero **STEP 2 solo pausa en `[Console]::ReadLine()`** y marca `$webhookEnabledWindow=$true` **sin comprobar por API RO** (`GET /v1/webhook_endpoints/we_1UnKJO3bZf7cqrTsyCD5SQdC`) que `status === 'enabled'` ni que el endpoint escuche eventos de cuenta propia (`application === null`). Tampoco `runExecuteIntegral` verifica `status === 'enabled'` antes de crear fixtures.
3. **Observabilidad en `src/main.ts` (69–85):** `request_received` en logs `app` no incluye `/api/v1/webhooks/stripe`; los logs `type=request` en Render requieren workspace Pro+. La ausencia de `type=request` en API no demuestra por sí sola ausencia de solicitudes.
4. **Fix Dahlia H-API-1 (`src/` E.9.11.3)** sigue siendo necesario e independiente: cuando Stripe sí entregue `invoice.paid`/`invoice.payment_failed`, el SHA live `1289dab5…` los ignoraría en silencio sin ese fix.

**Hipótesis pendientes sobre por qué hubo 0 entregas (a confirmar con el comando RO):**
- **H-DEL-1 (principal):** el endpoint permaneció `disabled` durante STEP 3 (no guardado / toggle en otro contexto o vista / Enter previo a persistir) y STEP 2 no lo bloqueó por falta de check RO `status === 'enabled'`.
- **H-DEL-2 (alcance Connect):** `we_1UnKJO3bZf7cqrTsyCD5SQdC` podría tener `application != null` (*Connected accounts* en vez de *Your account*). El script RO lo inspecciona sin mutar.
- **H-DEL-3 (entorno/destino Stripe Workbench):** diferencia entre destino v2/Workbench y endpoint clásico v1 o sandbox distinto en el Dashboard.

### Herramienta RO preparada (0 mutaciones; `src/` intacto)

- `backend/tools/fase6-3-7e9-11-4-render-logs-ro.mjs` (`offline` PASS 14/14; modo `audit-ro`).
- Pineado estrictamente a `srv-dccos7brjlhs739od40g` (`drinkquest-api-integration-test-01`); rechaza IT-02 y producción.
- Consulta `GET /v1/services/:id` → `ownerId`, luego `GET /v1/logs` con paginación `nextStartTime`/`nextEndTime` en `2026-12-17T23:54:10Z..2026-12-18T01:17:08Z`.
- Separa sondas sintéticas **H01a/H01b/H02** (`Webhook Stripe sin rawBody`, `Firma webhook inválida`, `evt_e9102_dedup_*` / `e9.10.dedup_probe`) de posibles entregas reales (`evt_1Un…`, `sub_1Un…`, `barId` del manifiesto).
- Documenta limitaciones (`UNAVAILABLE_OR_EXPIRED_WINDOW`, `APP_ONLY_NO_HTTP_REQUEST_LOGS`, 403) sin asumir cero solicitudes.
- Opcional RO: si `DQ_IT_STRIPE_SECRET_KEY` está en sesión, consulta `GET /v1/webhook_endpoints/we_1UnKJO3bZf7cqrTsyCD5SQdC` (0 mutación) para verificar `application`, `url`, `api_version`, `enabled_events`, `status`.
- Salida: `backups/fase6-3-7e9-runs/d71e9a1d/e9-11-4-render-logs-ro.json`.

### Comando PowerShell agrupado RO (owner; 0 mutaciones; no habilita ni reenvía webhooks)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend

# 0) Validación offline local (0 red)
node .\tools\fase6-3-7e9-11-4-render-logs-ro.mjs offline

# 1) Credenciales solo en memoria (NO imprimir)
$env:RENDER_API_KEY = '<rnd_...>'
$env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_...>'   # opcional, solo GET webhook_endpoints/account
$env:E9_10_RUN_ID = 'd71e9a1d'
$env:E9_11_4_START_TIME = '2026-12-17T23:54:10Z'
$env:E9_11_4_END_TIME = '2026-12-18T01:17:08Z'

# 2) Auditoría RO exclusiva de drinkquest-api-integration-test-01 (srv-dccos7brjlhs739od40g)
node .\tools\fase6-3-7e9-11-4-render-logs-ro.mjs audit-ro
# Escribe: backups/fase6-3-7e9-runs/d71e9a1d/e9-11-4-render-logs-ro.json

# 3) Limpiar credenciales de memoria
Remove-Item Env:RENDER_API_KEY, Env:DQ_IT_STRIPE_SECRET_KEY, Env:E9_10_RUN_ID, Env:E9_11_4_START_TIME, Env:E9_11_4_END_TIME -ErrorAction SilentlyContinue
```

### Decisión sobre publicar fix Dahlia + `sync-smoke`

- **Primero (GO inmediato):** ejecutar la auditoría RO anterior para confirmar (a) que `we_1UnKJO3bZf7cqrTsyCD5SQdC` tiene `application=null` (Your account, no Connect) y (b) si Render IT-01 registró únicamente H01/H02 en la ventana.
- **Publicar fix Dahlia en IT-01 + `sync-smoke`:** **GO CONDICIONADO** (pendiente de autorización expresa de publicación del owner + resultado RO sin anomalía Connect/URL). Antes de correr `sync-smoke`, incorporar además una verificación RO `status === 'enabled'` tras STEP 2 (solo `tools/`, sin tocar `src/`) para impedir otro run con webhook apagado.

## 5.12 E.9.11.5 — Auditoría RO (credenciales ausentes) + endurecimiento fail-closed del orquestador

**Alcance:** solo `tools/` + docs. `src/` Dahlia H-API-1 **preservado**. 0 mutaciones Stripe/Render. 0 commit/push/deploy. 0 habilitación de webhooks.

### Credenciales en el entorno de esta sesión

| Variable | Process | User | Machine |
|----------|---------|------|---------|
| `RENDER_API_KEY` | ausente | ausente | ausente |
| `DQ_IT_STRIPE_SECRET_KEY` | ausente | ausente | ausente |
| `STRIPE_SECRET_KEY` | ausente | ausente | ausente |

Por actividad 4: **no se ejecutó** `audit-ro`. El JSON `backups/fase6-3-7e9-runs/d71e9a1d/e9-11-4-render-logs-ro.json` **no se generó** en esta sesión.

### Comando PowerShell agrupado RO (owner; 0 mutaciones)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend

# 0) Validación offline local (0 red)
node .\tools\fase6-3-7e9-11-4-render-logs-ro.mjs offline
node .\tools\fase6-3-7e9-11-5-webhook-enable-ro.mjs offline

# 1) Credenciales solo en memoria (NO imprimir)
$env:RENDER_API_KEY = '<rnd_...>'
$env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_...>'
$env:E9_10_RUN_ID = 'd71e9a1d'
$env:E9_11_4_START_TIME = '2026-12-17T23:54:10Z'
$env:E9_11_4_END_TIME = '2026-12-18T01:17:08Z'

# 2) Auditoría RO exclusiva de drinkquest-api-integration-test-01 (srv-dccos7brjlhs739od40g)
node .\tools\fase6-3-7e9-11-4-render-logs-ro.mjs audit-ro
# Escribe: backups/fase6-3-7e9-runs/d71e9a1d/e9-11-4-render-logs-ro.json

# 3) Limpiar credenciales de memoria
Remove-Item Env:RENDER_API_KEY, Env:DQ_IT_STRIPE_SECRET_KEY, Env:E9_10_RUN_ID, Env:E9_11_4_START_TIME, Env:E9_11_4_END_TIME -ErrorAction SilentlyContinue
```

### Endurecimiento implementado (`tools/`)

1. Nuevo `fase6-3-7e9-11-5-webhook-enable-ro.mjs` — GET Stripe Sandbox únicamente. Fail-closed si falla cualquiera de: cuenta `acct_1Tpypj3bZf7cqrTs`, ID `we_1UnKJO3bZf7cqrTsyCD5SQdC`, `status`, URL IT-01, API `2026-06-24.dahlia`, `livemode=false`, `application=null` (eventos de cuenta propia), 8 eventos requeridos (o `*`), webhook Sandbox→producción `disabled`.
2. `fase6-3-7e9-10-it01-deploy-and-run.ps1`: **STEP 2b** tras la pausa manual y **antes de STEP 3 / fixtures**. Si el check RO falla, no se crean fixtures; STEP 4 exige deshabilitar el webhook.
3. `runExecuteIntegral` repite el mismo check **después de `pinAccount` y antes de crear manifiesto/fixtures**. Un skip durante execute no existe.
4. Modo preparado (no ejecutado): `sync-smoke-execute` → `execute-sync-smoke`, salida en tiempo real, timeout 1200s (override `DRINKQUEST_IT_E9_11_5_SYNC_SMOKE_TIMEOUT_SEC`), cleanup solo con `runId` exacto. HTTP 200 de Stripe **no** se trata como prueba de sync (`/bars/me/access` alineado a Stripe).

### Orden operativo actualizado

`STEP1 RO disabled → STEP1b preflight → STEP2 pausa enable → STEP2b RO enabled fail-closed → STEP3 fixtures → cleanup runId exacto → STEP4 disable+RO`.

### GO / NO_GO E.9.11.5

| Decisión | Veredicto |
|----------|-----------|
| Offline 11.4 / 11.5 / integral / PS1 | **GO** tras PASS de esta sesión |
| Auditoría live `audit-ro` desde Cursor | **NO_GO** (credenciales ausentes; owner ejecuta el comando anterior) |
| Publicación selectiva IT-01 (fix Dahlia) | **NO_GO** (falta JSON RO + autorización expresa de deploy; SHA live sigue `1289dab5…`) |
| `sync-smoke-execute` ahora | **NO_GO** (requiere publicación previa + STEP 2b live PASS + autorización de mutación) |
| Integral completa / IT-02 / prod / habilitar webhooks desde Cursor | **NO_GO** |

## 5.13 E.9.12 — Auditoría owner + publicación selectiva Dahlia / IT-01

**Evidencia JSON** (`backups/fase6-3-7e9-runs/d71e9a1d/e9-11-4-render-logs-ro.json`, `AUDIT_EXIT_CODE=0`, `generatedAt=2026-12-18T18:31:20.973Z`, `mutations=0`):

| Campo | Valor |
|-------|--------|
| Servicio | `srv-dccos7brjlhs739od40g` / `drinkquest-api-integration-test-01` |
| Ventana | `2026-12-17T23:54:10Z` .. `2026-12-18T01:17:08Z` |
| `log_availability` | `APP_ONLY_NO_HTTP_REQUEST_LOGS` (plan free; request logs Pro+) |
| `webhook_entries` | 10 |
| Sintéticos | H01a=2, H01b=2, H02=2 |
| Candidatos reales | `matchedAppOrEventRefs=0`, `httpOutsideProbeWindow=0` |
| Señales handler | orphan/ownership/pin/handler_failed/stale/closed/invoice_missing = 0 |
| Webhook RO | `we_1UnKJO3bZf7cqrTsyCD5SQdC` `status=disabled`, URL IT-01, API `2026-06-24.dahlia`, `application=null`, `connect_only=false`, 8 eventos, `anomalies=[]` |

Los 4 `APP_STRIPE_SIGNAL_UNCLASSIFIED` son `request_completed` HTTP 200 del interceptor para las sondas H01/H02 (dos tandas: `23:56:11Z` y `00:37:00Z`). HTTP 200 de esas sondas **no** prueba sync comercial.

**Diagnóstico cerrado:** Stripe no entregó eventos reales de `d71e9a1d` a IT-01. H-DEL-2 (Connect-only) queda **descartada**. El endpoint apunta a IT-01, API Dahlia, alcance de cuenta propia. Causa operativa compatible: webhook `disabled` durante la ventana (H-DEL-1) + STEP 2 sin check RO `enabled` (ya endurecido en E.9.11.5). El fix Dahlia sigue siendo necesario para `invoice.*` cuando sí haya entregas.

**Autodeploy (antes del push):** actas E.4/E.5 documentan Auto-Deploy **Off** en IT-01, IT-02 y producción (`drinkquest-api` sigue `main`). Este push es solo `integration/cloud-it`. GitHub Actions del repo no despliega Render. Sin `RENDER_API_KEY` en Cursor no se releyó el flag live; el aislamiento de rama + Auto-Deploy Off histórico no muestra riesgo de desplegar IT-02/prod por este push.

**Health observado en esta sesión (pre-deploy):** IT-01 **HTTP 502**, IT-02 **HTTP 502**, producción `drinkquest-api.onrender.com` **HTTP 200**. El 502 de IT free es compatible con instancia dormida/no disponible; el deploy IT-01 y el health post-deploy quedan en el comando owner.

### Commit selectivo E.9.12 (ajenos preservados)

Incluye fix Dahlia `src/modules/payments/*`, tooling E.9.10–E.9.11.5 y esta acta. Excluye docs/tools D7/E4–E8, `FASE6_3_5*`, `backups/` y secretos.

`sync-smoke` exige: identidad `metadata.barId` en Customer+Subscription; vínculo `/bars/me/access` alineado a Stripe (`ACTIVE`/`EXPLORER`); transición real a `ACTIVE`/`LEGEND` contra la suscripción releída; HTTP 200 de Stripe no basta.

## 6. Comando PowerShell agrupado definitivo (owner; no ejecutar desde Cursor)

> `predeploy-ro` PASS y `deploy-it01-only` DONE. **No repetir deploy.** Completar §5.6 (Stripe RO + 3× bar_fixture) antes de un nuevo `revalidation-execute`.

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend

# 0) Offline local (0 red)
.\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode offline

# 1) Credenciales solo en memoria (NO imprimir ni guardar)
$env:RENDER_API_KEY = '<rnd_...>'
$env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_...>'   # con Invoices:Write + Test Clocks:Write + resto §4
$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01 = '1289dab5b4b593dee0918ce94a20a100dc755ebb'

# Opcionales (misma ventana):
# $env:DQ_IT_STRIPE_WEBHOOK_SECRET = '<whsec_...>'   # E9-H02 HMAC+dedup
# $env:DQ_IT01_VERIFY_TOKEN = '<otp_6dig>'           # desbloquea Checkout/cancel DQ
# $env:DQ_IT01_ADMIN_TOKEN = '<jwt_admin>'           # T10
# $env:DRINKQUEST_IT_E9_10_CHECKOUT_WINDOW = '1'     # default 1; ventana Checkout única
# $env:DRINKQUEST_IT_E9_10_CHECKOUT_PAUSE = '1'      # default 1; Enter tras completar URLs

# 2) Revalidación integral consolidada
$env:DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED = '1'
$env:DRINKQUEST_IT_E9_10_INTEGRAL_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'
.\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode revalidation-execute

# Orden automático (E.9.10.4): STEP1 RO precheck → STEP1b preflight-fixtures (0 red) →
#   STEP2 pausa webhook → STEP3 execute-integral → (cleanup runId exacto si falla) →
#   STEP4 disable+RO → STEP5 health. ExitCode real; sin falso DONE.
# Pasos manuales estrictamente indispensables durante el comando:
#   A) Tras preflight PASS: habilitar SOLO we_1UnKJO3bZf7cqrTsyCD5SQdC → Enter
#   B) Si salen E9_10_2_CHECKOUT_URL_*: completar esas Checkout Sessions (tarjeta test) → Enter
#   C) Deshabilitar webhook E9 → Enter
#   D) (Opcional) OTP verify-email si se quiere cancel/checkout vía endpoints DQ

# Recuperación SOLO con runId exacto (impreso como E9_10_RUN_ID=...; NUNCA "el más reciente"):
# $env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_...>'
# $env:DRINKQUEST_IT_STRIPE_E9_RESTORE='1'
# $env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED='1'; $env:DRINKQUEST_IT_STRIPE_E9_EXECUTE='1'; $env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED='1'
# $env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID='<runId>'; $env:E9_10_RUN_ID='<runId>'
# node .\tools\fase6-3-7e9-10-2-integral.mjs resume-cleanup

# Cierre E.9 (después de evidencia integral suficiente) — 1 restore deploy IT-01:
# $env:RENDER_API_KEY = '<rnd_...>'
# $env:DRINKQUEST_IT_E9_10_RESTORE_RENDER_AUTHORIZED = '1'
# .\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode restore-render-it01
# + retirar Write de rk_test_...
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
| Offline E.9.10.5 (PM + handoff) | **GO** |
| Offline E.9.10.6 (inventory + bar cleanup modes) | **GO** |
| Stripe residual `f09596dd` (12 deleted) | **GO** tras `verify-stripe-residual-ro=PASS` |
| Cleanup 3× `bar_fixture` (owner) | **GO** (`cleanup-bar-fixtures`; 409 → override temporal documentado) |
| Nueva `revalidation-execute` integral completa | **NO_GO** (usar `execute-selective` §5.9) |
| Offline E.9.11.1 (predicados + stream PS1) | **GO** tras `offline` PASS |
| RO `audit-webhook-history-ro` d71e9a1d (owner) | **GO** |
| `execute-selective sync-smoke` (owner; webhook ENABLED en ventana) | **GO** tras offline PASS + webhooks RO revisados o aceptando riesgo de diagnóstico |
| Reconcile RO + cleanup BAR `d71e9a1d` (owner, §5.7) | **GO** (completado) |
| Diagnóstico E.9.11 sync (`d71e9a1d`) | **GO** (cerrado en docs §5.8; sin mutaciones) |
| Confiar PASS C04 / F01 de `d71e9a1d` | **NO_GO** (invalidado §5.9) |
| Redeploy IT-01 / cambio `src/` | **NO_GO** hasta autorización expresa post E.9.11.2 |
| E.9.11.2 diagnóstico Dahlia (docs §5.10) | **GO** (cerrado; sin mutar `src/`) |
| Patch H-API-1 Dahlia en `src/` (E.9.11.3) | **GO** (código + tests locales; sin commit/deploy) |
| Auditoría RO Render IT-01 + config webhook E9 (E.9.11.4, owner) | **GO** (JSON `d71e9a1d` AUDIT_EXIT_CODE=0; §5.13) |
| Endurecimiento STEP 2b RO webhook `enabled` (E.9.11.5, `tools/`) | **GO** tras offline PASS |
| Publicar / deploy IT-01 del fix Dahlia (E.9.12) | **GO** commit+push `integration/cloud-it`; deploy IT-01 solo con comando owner (credenciales Render ausentes en Cursor) |
| `sync-smoke-execute` | **NO_GO** hasta autorización expresa posterior al deploy IT-01 |
| Owner: deliveries Dashboard + logs IT-01 (§5.10/§5.11/§5.13) | **GO** cerrado: 0 entregas reales; solo sondas H01/H02 |
| Re-cancelar subs/schedules ya canceled/released | **NO_GO** |
| Repetir integral / declarar E.9 cerrada | **NO_GO** |
| Run `5cafc113` residual Stripe | **GO** (`resources=[]`; no cleanup obligatorio) |
| Cerrar E.9 solo con Stripe-direct o sin evidencia `/bars/me/access` | **NO_GO** |
| Redeploy IT-01 ahora (ya live `1289dab5…`) / deploy IT-02 / app-clock día 8 sin autorización expresa | **NO_GO** |
| Deploy / revalidación / mutaciones Stripe desde Cursor | **NO_GO** |
| Deploy IT-02 / variables Stripe en IT-02 / tocar `main`, prod o Android | **NO_GO** |
| Repetir migraciones, respaldos o rotación PG | **NO_GO** |
| Declarar E.9 cerrada o PASS DrinkQuest solo por HTTP 200 de Stripe | **NO_GO** |
