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

## 4. Riesgo R1 (posible defecto comercial) — tratamiento sin debilitar predicados
**R1 — carrera `customer.subscription.updated(past_due)` vs `invoice.payment_failed` (renovación).** `shouldStartGrace` solo inicia gracia si el estado
local previo es `ACTIVE`. Si el evento `subscription.updated(past_due)` se procesa primero, el estado local ya es `PAST_DUE` y la gracia no arranca.

Cómo lo reporta el runner (`classifyRenewalGraceOutcome`; `predicateRenewalGraceStarted` NO cambia):
| Observación | Estado de la fila | Estado global del ps1 |
|---|---|---|
| Stripe prueba renovación rechazada + `PAST_DUE` **sin** gracia (`commercialState≠RENEWAL_GRACE`, sin `graceStartedAt/EndsAt`) | **`FAIL_R1_GRACE_NOT_STARTED`** (defecto confirmado) | `FAILED` |
| Hay gracia pero ventana ≠ 7 d, plan o beneficios incorrectos | `FAIL_GRACE_STATE_MISMATCH` | `FAILED` |
| Stripe no prueba el rechazo / no hay lectura de access / access aún no está `PAST_DUE` | `PENDING_STRIPE_RENEWAL_REJECTION_NOT_PROVEN` / `PENDING_NO_ACCESS_EVIDENCE` / `PENDING_ACCESS_NOT_PAST_DUE` | `COMPLETED_WITH_PENDING` |
| Gracia exacta 7 d + beneficios + recuperación | `PASS` (solo inicio de gracia; día 8 sigue pendiente) | — |

Evidencia conservada si R1 se manifiesta: `detail.r1Evidence` (access observado, `pollWaitedMs`, estado de la suscripción y de la última factura en Stripe) en
`e9-10-2-integral-results.json`, y el orden real de eventos en `e9-11-1-webhook-history-ro.json` (el ps1 ejecuta `audit-webhook-history-ro` solo con GET tras la ventana).
En ese caso **no se intenta recuperación** (no se altera el estado que evidencia el defecto) y la corrección en `src/` requiere autorización explícita.

## 5. Permisos Stripe
### 5.1 Preflight READ_ONLY estricto
`e9-19-permissions-probe` solo emite **GET** (`/invoices`, `/subscriptions`, `/customers`, `/payment_methods`, `/test_helpers/test_clocks`, `/events`, `/prices`):
`200` = lectura concedida, `403` = falta. **No hay POST/PUT/DELETE** y un 404 nunca se interpreta como permiso (`inconclusive`).
El modo `e9-19-preflight` además se niega a correr si hay variables de gate de escritura en el entorno. Pruebas offline lo verifican.

### 5.2 Permisos de ESCRITURA sin verificar (no comprobables con GET)
| Permiso | Para qué | Evidencia previa |
|---|---|---|
| **Invoices: Write** | recuperación por pago (`POST /invoices/:id/pay`) | **ninguna** |
| **Test clocks: Write (advance)** | avanzar el reloj (first-charge-fail, renewal-grace) | create/delete en 465bca45; **advance no ejercido** |
| Subscriptions: Write | crear / upgrade | 465bca45 |
| Customers: Write | customer en Test Clock, PM por defecto | 465bca45 |
| PaymentMethods: Write | adjuntar `chargeCustomerFail` / válido | 465bca45 |

Sin Invoices:Write o Test clocks:Write la ejecución quedaría incompleta (sin recuperación o sin avance de reloj) y habría creado recursos. Por eso
`e9-19-execute` exige `DRINKQUEST_IT_E9_19_STRIPE_WRITE_PERMS_CONFIRMED=1` (confirmación manual del owner). **No se amplían permisos automáticamente.**

### 5.3 Cómo comprobarlos en el Dashboard Sandbox (manual, sin copiar el valor de la clave)
1. En el Dashboard, selecciona la cuenta/sandbox `acct_1Tpypj3bZf7cqrTs` (modo de prueba/sandbox; nunca producción).
2. **Developers → API keys** (en algunos Dashboards: *Workbench → API keys*). Localiza la **clave restringida** usada como `DQ_IT_STRIPE_SECRET_KEY`
   (identifícala por su nombre y los últimos 4 caracteres; no copies ni pegues el secreto).
3. Abre la clave (**Edit / Ver permisos**) y revisa la lista de permisos. Debe estar en **Write** (o *Read & write*):
   - **Invoices** (Billing) → Write
   - **Test clocks** (Billing / Test helpers) → Write
   - **Subscriptions** → Write
   - **Customers** → Write
   - **PaymentMethods** → Write
   y en **Read** como mínimo: Events, Prices, Webhook endpoints, Accounts.
4. Si falta Invoices:Write o Test clocks:Write: **no ejecutes**. Decide si ampliar la clave (acción manual del owner, tú decides) y vuelve a confirmar.
   Los nombres exactos pueden variar según la versión del Dashboard.
5. Una vez confirmados, exporta `DRINKQUEST_IT_E9_19_STRIPE_WRITE_PERMS_CONFIRMED='1'` solo en la sesión de ejecución.

## 6. Día 8 de la gracia — PENDIENTE (no aprobado en E.9.19)
`E9-T15/F03-grace-day8` permanece `REQUIRES_APP_CLOCK_DEPLOY`. Probar solo el inicio de la gracia no demuestra que a los 8 días se suspenda el acceso.
El estado global admitido para esta fase es `COMPLETED_WITH_PENDING` aun con las tres rutas en PASS.

## 7. Veredictos y cleanup
`runExecuteIntegral` usa `runOrderedCleanup` (cancelar suscripciones Stripe → hard-delete BAR → resto Stripe; retiene Stripe si el BAR queda pendiente)
y persiste `verdicts.{commercial,cleanup,global}`; `COMMERCIAL_PASS_CLEANUP_PENDING` no invalida la evidencia comercial pero impide el PASS global.

## 8. Recursos que crearía la ejecución (autorizada)
3 BAR fixtures, 3 Test Clocks, 3 customers, 3 suscripciones, 7 PaymentMethods (slot: 2 + 2 + 3). Cleanup por `runId` exacto.

## 9. Comandos (SHA desplegado ≠ SHA del tooling)
- `DRINKQUEST_IT_E9_TARGET_SHA_IT01` = SHA **desplegado** en IT-01: `98e1306ef876094c6558c9d3ab94b5a9a8ee7a80` (debe coincidir con el live de Render).
- `DRINKQUEST_IT_E9_19_TOOL_SHA` = HEAD del worktree con el tooling (commit local, **no desplegado**). El preflight exige: HEAD == TOOL_SHA, el SHA desplegado es ancestro,
  worktree limpio y **cero diferencias** en `src/ prisma/ package.json package-lock.json` entre ambos.
- Preflight (solo lectura): ver el mensaje de entrega para el SHA vigente. Ejecución agrupada: mismo entorno + gates + `DRINKQUEST_IT_E9_19_STRIPE_WRITE_PERMS_CONFIRMED=1`.
- Previas: SHA IT-01/IT-02, Auto-Deploy, health ×3, workers off, `BAR_GRACE_DAYS` = 7, sin override de hard-delete, webhooks disabled, lectura Stripe,
  preflight de fixtures. Posteriores: webhook disabled, health ×3, SHAs IT-01/IT-02/prod sin cambios, workers off, inventario residual y auditoría RO del historial de webhooks.
---

## Addendum E.9.19.1

Run 322b68b6: first-charge-fail PASS (evidencia valida, no se repite); renewal-grace FAIL_R1 (causa raiz confirmada y corregida en backend); upgrade-fail pendiente (defecto en markPastDue + hueco de evidencia del runner, corregidos). Ver docs/FASE6_3_7E9_19_1_R1_GRACE_ORDER_FIX.md. Dia 8 de gracia: PENDIENTE.
