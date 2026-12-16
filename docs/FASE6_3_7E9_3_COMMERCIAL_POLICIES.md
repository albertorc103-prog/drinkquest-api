# FASE 6.3.7E.9.3 — Políticas comerciales, endurecimiento Stripe y preparación live

**Fecha:** 2026-12-16  
**Rama:** `integration/cloud-it`  
**Estado:** CÓDIGO + OFFLINE PREPARADOS — **sin execute, sin mutaciones Stripe, sin Dashboard/Render**

## 0. Recepción (cinco apartados)

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto y evidencia aprobada | Recibido |
| 2 | Políticas comerciales DEC-01..09 | Recibido |
| 3 | Implementación autorizada | Recibido y aplicado (mínimo necesario) |
| 4 | Validaciones y runner live | Recibido (matriz A–I; execute no activado) |
| 5 | Restricciones | Recibido y respetado |

## 1. Gaps detectados → solución

| Gap | Causa | Solución E.9.3 |
|-----|-------|----------------|
| Upgrade sin prorrateo/SCA explícitos | `tryUpdateExistingSubscription` omitía behaviors | `proration_behavior=always_invoice` + `payment_behavior=pending_if_incomplete`; pending local hasta pago |
| `status=active` tratado como upgrade cobrado | Sync aplicaba price inmediatamente | `shouldApplyPlanFromStripe` + `pending_update` / incomplete |
| Downgrade inmediato | Misma ruta update in-place | Subscription Schedules a `current_period_end` |
| Cancel saliente bloqueada | Port `blocked_awaiting_policy` sin impl | DEC-04 `cancel_at_period_end`; DEC-07 `subscriptions.cancel` si flag |
| PAST_DUE apagaba QR al instante | Sin gracia | `graceStartedAt`/`graceEndsAt` sticky 7d; acceso vía reloj app |
| Webhook sin dedup `event.id` | Solo watermark Redis por sub | Tabla `stripe_webhook_events` claim→process→mark |
| Trial Stripe no parametrizado | Solo trial local registro BAR | `BAR_TRIAL_ENABLED` default false + `BarTrialEligibility` hash |
| Eventos E9 incompletos | Faltaba created/pending_update | Lista required/optional documentada (Dashboard manual) |

## 2. Archivos modificados / creados

### Schema / migración
- `prisma/schema.prisma` — campos BarSubscription + `StripeWebhookEvent` + `BarTrialEligibility`
- `prisma/migrations/20261216120000_e93_commercial_policies/migration.sql`

### Código
- `src/modules/payments/stripe-commercial-policy.util.ts` (+ `.spec.ts`)
- `src/modules/payments/stripe-webhook-dedup.service.ts`
- `src/modules/payments/stripe-subscription-sync.service.ts` (+ specs)
- `src/modules/payments/bar-stripe-checkout.service.ts`
- `src/modules/payments/stripe-webhook.controller.ts` (+ specs)
- `src/modules/payments/payments.module.ts`
- `src/modules/subscriptions/bar-access.rules.ts` (+ specs)
- `src/modules/subscriptions/enums/bar-access-denial-reason.enum.ts`
- `src/modules/subscriptions/subscription-provider-cancellation.port.ts` (+ specs)
- `src/modules/subscriptions/bar-subscription.service.ts` (`trialConsumedAt`)
- `src/modules/bars/bars.controller.ts` — `POST subscription/cancel-at-period-end`
- `src/config/subscription.config.ts`

### Runner / docs
- `tools/fase6-3-7e9-stripe-prep.mjs` — matriz A–I, eventos, permisos, DECs
- `docs/FASE6_3_7E9_3_COMMERCIAL_POLICIES.md` (este archivo)

## 3. Migraciones y compatibilidad

- **Expand-only:** columnas nullable / defaults; tablas nuevas.
- Filas existentes: `cancel_at_period_end=false`, sin gracia/pending.
- Sin backfill obligatorio.
- Requiere `prisma migrate deploy` (o migrate en IT) **antes** de execute; **1 deploy IT-01** mínimo para código+migración (IT-02 opcional parity).

## 4. Eventos webhook E9 (Dashboard manual — no desde Cursor)

### Obligatorios
`checkout.session.completed`, `customer.subscription.created|updated|deleted`, `customer.subscription.pending_update_applied|pending_update_expired`, `invoice.paid`, `invoice.payment_failed`

### Opcionales
`customer.subscription.trial_will_end`, `subscription_schedule.created|updated|completed|canceled|released`

API version: `2026-06-24.dahlia` (sin cambio Dashboard desde Cursor).

## 5. Matriz de permisos API (recurso / operación)

Ver `E9_PERMISSIONS_MATRIX` en prep. Resumen adicionales vs credentials-check:

| Recurso | Ops | ¿Necesario? |
|---------|-----|-------------|
| Subscription Schedules | Read/Write | Sí (execute DEC-03) |
| Payment Methods | Read/Write | Sí fixtures execute |
| Invoices | Read | Sí prorrateo/gracia |
| Events | Read | Opcional reconciliación |
| Test Clocks | Read/Write | Opcional simulación tiempo |
| Refunds Write | — | **No** (DEC-08) |

Account pin: fijar `acct_…` exacto del propietario (no solo fingerprint `d2cc505bf840`).

## 6. Test Clocks vs reloj DrinkQuest

- Test Clocks: trial, renovación, avance de facturación Stripe.
- Gracia DEC-06: `graceEndsAt` se evalúa con **Date del backend** en `bar-access.rules`. Avanzar solo el Test Clock **no** aprueba la expiración interna.
- Escenarios Checkout interactivos / 3DS: evidencia diferenciada (Payment Method test + `pending_if_incomplete`); no declarar PASS sin correlación invoice/pending_update.

## 7. Comandos PowerShell seguros (sin execute)

```powershell
cd C:\Users\Beto\Documents\vesper\backend

# Offline guards
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode offline

# Unitarios relevantes
npx jest src/modules/payments/stripe-commercial-policy.util.spec.ts src/modules/payments/stripe-webhook.controller.spec.ts src/modules/payments/stripe-subscription-sync.service.spec.ts src/modules/subscriptions/bar-access.rules.spec.ts src/modules/subscriptions/subscription-provider-cancellation.port.spec.ts --runInBand

# Prisma + build (sin infra local Stripe)
npx prisma generate
npx tsc -p tsconfig.build.json --noEmit

# credentials-check: NO repetir salvo pin/permisos ampliados
# .\tools\fase6-3-7e9-stripe-automate.ps1 -Mode credentials-check
# execute: PROHIBIDO en esta ventana
# .\tools\fase6-3-7e9-stripe-automate.ps1 -Mode execute   # no activar
```

## 8. Despliegues mínimos justificados

| Paso | Deploys | Notas |
|------|---------|-------|
| Offline / unit / generate | **0** | |
| Migración + código IT-01 pre-execute | **1** | Requiere auth Render |
| IT-02 parity | 0–1 | Opcional |
| Habilitar webhook E9 | 0 código | Solo Dashboard manual en ventana execute |

## 9. Restore (incluso ante fallos)

1. Listar/cancelar solo fixtures `dq_e9_run_id` de la corrida (Subscriptions/Schedules/Customers).  
2. Confirmar **0** entregas pendientes del webhook E9; deshabilitar E9.  
3. Confirmar webhook Sandbox→prod sigue deshabilitado; **no** replay E9 a producción.  
4. Preservar Legend/historicos.  
5. `restore-resume` del automate.  
6. Retirar env temporales; health IT-01/IT-02.

## 10. Android (solo documentación; sin cambios)

Posibles necesidades UI posteriores: mostrar importe prorrateado Stripe (no calcular), estado `pendingPlan` / SCA, cancelación al fin de periodo, countdown gracia, downgrade programado.

## 11. Probes E.7/E.8

Confirmado: probes temporales E.7/E.8 **deben retirarse antes de producción** (no parte del deploy prod).

## 12. Confirmaciones de restricción

- Sin operaciones Stripe reales desde Cursor en esta ventana.  
- Sin claves live; sin secretos de terminal.  
- Sin modificar Dashboard / Render / producción / Android.  
- Sin workers globales nuevos; sin execute.  
- Sin commit/push/merge/deploy.  
- Rama `integration/cloud-it`; cambios Git previos preservados.
