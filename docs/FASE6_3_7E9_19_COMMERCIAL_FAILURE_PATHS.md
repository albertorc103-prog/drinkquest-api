# E.9.19 — Rutas de fallo comercial agrupadas (upgrade rechazado, primer cobro rechazado, renovación rechazada)

Estado: **preparado, NO ejecutado** (0 recursos creados, 0 webhooks habilitados, sin push/deploy, `src/` sin cambios).
Backend desplegado en IT-01: `98e1306ef876094c6558c9d3ab94b5a9a8ee7a80`. Solo cambió **tooling** (`tools/`) y docs.

## 1. Índice de evidencia comercial (E.9.18 → E.9.19)

| Caso | Evidencia live válida | Pendiente | Slot |
|---|---|---|---|
| Sync Stripe→DrinkQuest + upgrade exitoso EXPLORER→LEGEND | **PASS** (run 465bca45, `fc37516`; cleanup resuelto con `98e1306`) | — (**no repetir**) | `sync-smoke` |
| Primer cobro exitoso | Parcial (alta directa Stripe, invoice.paid → ACTIVE) | Checkout Hosted | `co-*` |
| Upgrade rechazado conserva plan | — | **E.9.19** | `upgrade-fail` |
| Primer cobro rechazado sin acceso pagado | — | **E.9.19** | `first-charge-fail` |
| Renovación rechazada → inicio de gracia 7 d | — | **E.9.19** | `renewal-grace` |
| Recuperación por pago | — | **E.9.19** (en `first-charge-fail` y `renewal-grace`) | idem |
| Vencimiento de gracia (día 8) | — | **NO aprobado en E.9.19**; requiere reloj de app o espera real | `E9-T15/F03` |
| Downgrade, cancelación fin de periodo/trial, renovación exitosa, trial único, beneficios por plan, Checkout, eliminación segura (live) | — | fases posteriores | varios |

PASS previos de `d71e9a1d` (C04/F01) permanecen **invalidados** (E.9.11.1).

## 2. Qué cambió en el tooling (sin tocar `src/`)

- `sync-predicates.mjs`: predicados **estrictos** y puros: `predicateUpgradeRejectedKeepsPlan`, `predicateFirstChargeRejectedNoPaidAccess`,
  `predicateRenewalGraceStarted` (ventana exacta de 7 días), `predicateRecoveredPaidActive`, evidencia Stripe
  (`stripeUpgradeRejectedStrict`, `stripeFirstChargeRejectedObserved`, `stripeRenewalRejectedObserved`, `stripeRecoveryObserved`),
  `evaluateStripeDrinkQuestAlignment`, `classifyStripePermissionProbe`, alias `e919`.
- `integral.mjs`: los 3 slots usan esos predicados (antes: `PAST_DUE || SUSPENDED || subscriptionActive=false` y
  `status===ACTIVE && subscriptionActive` aceptaban evidencia débil). `renewal-grace` ahora incluye recuperación. Modo `execute-e9-19`,
  modo `e9-19-permissions-probe`. Toda ejecución **selectiva** omite Checkout/admin salvo `DRINKQUEST_IT_E9_10_INCLUDE_CHECKOUT=1`.
- `deploy-and-run.ps1`: modos `e9-19-preflight` (solo lectura) y `e9-19-execute` (1 ventana de webhook).

## 3. Matriz de resultados esperados

### 3.1 `upgrade-fail` (E9-C04)
| Capa | Esperado para PASS |
|---|---|
| Preparación | sub EXPLORER `active` (PM válido) vinculada por webhook (`ACTIVE`/`EXPLORER`) |
| Acción | PM → `pm_card_chargeCustomerFail`; upgrade a LEGEND `always_invoice` + `pending_if_incomplete` |
| Stripe | rechazo efectivo (402 `card_declined`) **o** `pending_update` sin aplicar; precio sigue EXPLORER; sub `active` |
| DrinkQuest | `status=ACTIVE`, `plan=EXPLORER`, `qrEnabled=true`, `promoEnabled=false`, `canGenerateQr=true`, `canUsePromotions=false`, `commercialState ∈ {PAID_ACTIVE, UPGRADE_PENDING_PAYMENT}`, `pendingPlan ∈ {null, LEGEND}` |
| Estabilidad / coincidencia | +10 s después sigue igual; `evaluateStripeDrinkQuestAlignment` ok |
| NO es evidencia | HTTP 200 sin rechazo/pending; plan LEGEND aplicado; beneficios LEGEND |

### 3.2 `first-charge-fail` (E9-T12/T13)
| Capa | Esperado para PASS |
|---|---|
| Preparación | trial 30 d con `pm_card_chargeCustomerFail`; DrinkQuest `TRIAL` con `trialEndsAt = trial_end` de Stripe |
| Acción | Test Clock → `trial_end + 1 h` |
| Stripe | sub `past_due`/`unpaid`; última factura `open`, `billing_reason=subscription_cycle`, `attempt_count ≥ 1`, trial vencido |
| DrinkQuest (rechazo) | `PAST_DUE`, `subscriptionActive=false`, `canGenerateQr=false`, `canUsePromotions=false`, `qrEnabled/promoEnabled=false`, `commercialState=FIRST_PAYMENT_REJECTED`, **sin** `graceStartedAt/graceEndsAt` |
| Recuperación | PM válido + `POST /invoices/:id/pay` (`paid ≥ 1`, sin errores) → Stripe `active` |
| DrinkQuest (recuperado) | `ACTIVE`, `EXPLORER`, `PAID_ACTIVE`, QR activo, promos según plan (EXPLORER: no), sin gracia ni `pendingPlan` |
| Si falla el rechazo | no se intenta recuperación; resultado no-PASS (`PENDING_STRICT_FIRST_CHARGE_REJECTED_EVIDENCE`) |

### 3.3 `renewal-grace` (E9-F01/F02/F04 + recuperación)
| Capa | Esperado para PASS |
|---|---|
| Preparación | sub EXPLORER `active` vinculada (`ACTIVE`) |
| Acción | PM → `chargeCustomerFail`; Test Clock → `current_period_end + 1 h` |
| Stripe | `past_due`; factura `open` `subscription_cycle` con intento fallido |
| DrinkQuest (inicio de gracia) | `PAST_DUE`, `commercialState=RENEWAL_GRACE`, `subscriptionActive=true`, `canGenerateQr=true`, promos EXPLORER=false, `graceEndsAt − graceStartedAt = 7 d` exactos |
| Recuperación | PM válido + pago → Stripe `active`; DrinkQuest `ACTIVE`/`PAID_ACTIVE`, **gracia limpiada** |
| **Día 8** | **No se aprueba**: solo se prueba el *inicio* de la gracia. `E9-T15/F03` queda `REQUIRES_APP_CLOCK_DEPLOY` y el estado global es `COMPLETED_WITH_PENDING` |

## 4. Riesgo conocido a vigilar (no se enmascara)
**R1 — carrera `customer.subscription.updated` vs `invoice.payment_failed` (renovación).** `markPastDue` solo inicia gracia si el estado local
previo es `ACTIVE` (`shouldStartGrace`). Si `customer.subscription.updated(past_due)` se aplica primero, el estado local ya es `PAST_DUE`
y la gracia **no arrancaría**. Si ocurre, `renewal-grace` terminará en `PENDING_ACCESS_TIMEOUT` mostrando `PAST_DUE` con `subscriptionActive=false`:
es un **hallazgo de producto** (no del tooling) y su corrección requiere autorización para modificar `src/`. No se debilita el predicado.

## 5. Permisos Stripe
La clave actual se sondea sin ampliarla (`e9-19-permissions-probe`): GET de lectura y POST sobre **ids inexistentes**
(404 = permiso concedido, 403 = falta; 0 mutaciones). Probados por uso real en 465bca45: Accounts/Prices/Webhook endpoints/Events (R),
Customers/PaymentMethods/Subscriptions (W), Test Clocks (crear/eliminar). **No probados**: Invoices R/W y avance de Test Clock → los cubre el probe.
Si falta alguno, el preflight aborta **antes** de habilitar el webhook y se reporta (no se amplían permisos automáticamente).

## 6. Veredictos y cleanup (confirmado)
`runExecuteIntegral` usa `runOrderedCleanup` (cancelar suscripciones Stripe → hard-delete BAR → resto Stripe; retiene Stripe si el BAR queda pendiente)
y persiste `verdicts.{commercial,cleanup,global}`; `COMMERCIAL_PASS_CLEANUP_PENDING` no invalida la evidencia comercial pero impide el PASS global.

## 7. Recursos que crearía la ejecución (autorizada)
3 BAR fixtures, 3 Test Clocks, 3 customers, 3 suscripciones, 7 PaymentMethods (3 base + 4 de swap/recuperación). Cleanup por `runId` exacto.

## 8. Ejecución
```
$env:RENDER_API_KEY / DQ_IT_STRIPE_SECRET_KEY (solo sesión)
$env:DRINKQUEST_IT_E9_19_AUTHORIZED='1'            # gate propio de E.9.19
$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01='98e1306ef876094c6558c9d3ab94b5a9a8ee7a80'
$env:DRINKQUEST_IT_E9_19_TOOL_SHA='<HEAD del worktree con el tooling E.9.19>'
$env:DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED / _E9_AUTHORIZED / _E9_EXECUTE / _E9_MUTATE_AUTHORIZED = '1'
powershell -File tools\fase6-3-7e9-10-it01-deploy-and-run.ps1 -Mode e9-19-execute
```
Previas: SHA IT-01/IT-02, Auto-Deploy, health ×3, workers off, `BAR_GRACE_DAYS` = 7, sin override de hard-delete, webhooks disabled, permisos Stripe,
preflight de fixtures, worktree limpio con backend idéntico al desplegado. Posteriores: webhook disabled, health ×3, SHAs IT-01/IT-02/prod sin cambios,
workers off, inventario residual del `runId`.
