# FASE 6.3.7E.9.4 — Periodo gratuito, auditoría comercial y preparación definitiva Stripe

**Fecha:** 2026-12-16  
**Rama:** `integration/cloud-it`  
**Estado:** CÓDIGO + OFFLINE LISTOS — **execute bloqueado; sin Stripe live; sin Dashboard/Render**

## 0. Recepción (cinco apartados)

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto y estado aprobado | Recibido |
| 2 | Políticas definitivas (TRIAL-01..07 + DEC previas) | Recibido |
| 3 | Implementación y auditoría | Recibido y aplicado |
| 4 | Preparación definitiva live | Recibido (matriz T+A–I; execute off) |
| 5 | Restricciones | Recibido y respetado |

---

## 1. Resultado de pruebas nuevas y regresiones

| Suite | Resultado esperado |
|-------|-------------------|
| Trial eligibility / commercial state / policy util | Nuevas |
| Checkout / sync / webhook / access / cancel port | Regresión E.9.3 consolidada |
| Offline prep A–I + T1–T15 | PASS (sin execute) |

*(Ejecutar comandos §7; no re-ejecutar las 103 como bloque separado.)*

### Auditoría E.9.3 (validada en código)

| Ítem | Veredicto |
|------|-----------|
| Upgrade `always_invoice` + `pending_if_incomplete` | OK (pagado) |
| Plan change en `trialing` → `proration_behavior=none`, conserva `trial_end` | OK (E.9.4) |
| SCA/rechazo upgrade conserva plan | OK (`pending_update` / pending local) |
| Downgrade Subscription Schedules | OK |
| Cancel `cancel_at_period_end` / trial cancel inmediato | OK |
| Gracia 7d sticky; primer cobro post-trial sin gracia | OK |
| Dedup `event.id` claim→process | OK |
| Closed bar / ownership | OK |
| Refunds Write | Ausente (DEC-08) |

---

## 2. TypeScript / Prisma / build

| Check | Resultado (esta ventana) |
|-------|--------------------------|
| Jest consolidado E.9.3+E.9.4 | **112 passed** |
| `prisma validate` | PASS |
| `prisma generate` | PASS |
| `tsc -p tsconfig.build.json --noEmit` | PASS |
| Offline prep matriz T+A–I | PASS |
| `prisma migrate status` | No ejecutado contra DB local (restricción: sin infra local); aplicar en IT-01 en deploy |

Migraciones pendientes de aplicar en IT (no aplicadas desde Cursor):

1. `20261216120000_e93_commercial_policies`
2. `20261216140000_e94_trial_eligibility`

E.9.3 **no** se editó; E.9.4 es migración adicional.
---

## 3. Archivos modificados (E.9.4)

### Nuevos
- `prisma/migrations/20261216140000_e94_trial_eligibility/migration.sql`
- `src/modules/payments/bar-trial-eligibility.service.ts` (+ spec)
- `src/modules/payments/stripe-commercial-state.util.ts` (+ spec)
- `src/modules/payments/dto/admin-grant-trial-exception.dto.ts`
- `docs/FASE6_3_7E9_4_TRIAL_AND_LIVE_READINESS.md`

### Actualizados
- `prisma/schema.prisma` — status reserva/consumo + `BarTrialAdminException`
- `bar-stripe-checkout.service.ts` — PM always, trial 30d, reserva, plan change en trial, cancel trial
- `stripe-subscription-sync.service.ts` — `trial_end`, markConsumed
- `subscription.config.ts`, `stripe-commercial-policy.util.ts` — default 30d
- `subscription-plan.util.ts` — Explorer **sin** promociones comerciales
- `bar-subscription.service.ts` — no marcar `trialConsumedAt` en registro local
- `admin-subscriptions.controller.ts` + `admin.module.ts` — `POST .../trial/exception`
- `payments.module.ts`, `.env.example`, `fase6-3-7e9-stripe-prep.mjs`

---

## 4. Eventos adicionales Stripe Dashboard (pasada única)

### Obligatorios (añadir si faltan en webhook E9)

| Evento | Motivo |
|--------|--------|
| `customer.subscription.created` | Alta / trial |
| `customer.subscription.pending_update_applied` | Upgrade cobrado |
| `customer.subscription.pending_update_expired` | Upgrade rechazado/expirado |

Ya requeridos E.9.3 (verificar presentes):  
`checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`.

### Opcionales

| Evento | Motivo |
|--------|--------|
| `customer.subscription.trial_will_end` | Aviso / sync trial |
| `subscription_schedule.created\|updated\|completed\|canceled\|released` | Downgrade |

**No modificar Dashboard desde Cursor.** API version: `2026-06-24.dahlia`.

---

## 5. Permisos adicionales clave restringida (`rk_test_`)

Ya concedidos (credentials-check): Accounts Read, Products Read, Prices Read, Webhook Endpoints Read.

| Recurso (Dashboard) | Permiso | Endpoints / uso |
|---------------------|---------|-----------------|
| Customers | Write | `POST /v1/customers` fixtures |
| Checkout Sessions | Write | `POST /v1/checkout/sessions` T1–T4 |
| Subscriptions | Read + Write | retrieve/update/cancel; trial plan change |
| Subscription Schedules | Read + Write | downgrade DEC-03 |
| Invoices | Read | prorrateo / billing_reason |
| Payment Methods | Read (+ Write si attach test PM) | PM en trial |
| Events | Read | reconciliación / dedup |
| Test Clocks | Read + Write | simular 30d / renovación (**opcional**) |
| Refunds | **No Write** | DEC-08 |
| Products / Prices | **No Write** | históricos |

---

## 6. Account pin y webhook endpoint ID

1. Dashboard → Developers → Account → copiar **Account ID** `acct_…`.  
2. Comparar con fingerprint ya validado `d2cc505bf840` (no sustituye al pin).  
3. Exportar en PowerShell (sin pegar en chat):  
   `$env:DQ_IT_STRIPE_ACCOUNT_ID_PIN = 'acct_…'`  
4. Webhook E9 → copiar **Endpoint ID** `we_…` →  
   `$env:DQ_IT_STRIPE_E9_WEBHOOK_ENDPOINT_ID = 'we_…'`  
5. Re-ejecutar **solo** `credentials-check` tras ampliar permisos o fijar pin (no execute).

---

## 7. Comandos PowerShell definitivos (sin imprimir secretos)

```powershell
cd C:\Users\Beto\Documents\vesper\backend

# Cargar credenciales SOLO en tu sesión (no compartir, no echo)
# $env:DQ_IT_STRIPE_SECRET_KEY = 'rk_test_…'   # ya en tu perfil/sesión
# $env:DQ_IT_STRIPE_ACCOUNT_ID_PIN = 'acct_…'
# $env:DQ_IT_STRIPE_E9_WEBHOOK_ENDPOINT_ID = 'we_…'
# $env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK = '1'

.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode offline

npx prisma validate
npx prisma generate
npx prisma migrate status
npx tsc -p tsconfig.build.json --noEmit
# o: npm run build

npx jest src/modules/payments/bar-trial-eligibility.service.spec.ts `
  src/modules/payments/stripe-commercial-state.util.spec.ts `
  src/modules/payments/stripe-commercial-policy.util.spec.ts `
  src/modules/payments/bar-stripe-checkout.service.spec.ts `
  src/modules/payments/stripe-subscription-sync.service.spec.ts `
  src/modules/payments/stripe-webhook.controller.spec.ts `
  src/modules/subscriptions/bar-access.rules.spec.ts `
  src/modules/subscriptions/subscription-provider-cancellation.port.spec.ts `
  --runInBand

# credentials-check (solo si pin/permisos nuevos)
# .\tools\fase6-3-7e9-stripe-automate.ps1 -Mode credentials-check

# EXECUTE — NO activar hasta autorización expresa
# $env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED='1'
# $env:DRINKQUEST_IT_STRIPE_E9_EXECUTE='1'
# $env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED='1'
# .\tools\fase6-3-7e9-stripe-automate.ps1 -Mode execute
```

IT env trial (solo IT, nunca prod): `BAR_TRIAL_ENABLED=true`, `BAR_TRIAL_DAYS=30`.

---

## 8. Validación secreto de firma

Tras habilitar temporalmente el webhook E9 en ventana execute: enviar evento de prueba Dashboard → IT-01 debe responder 200 y persistir fila en `stripe_webhook_events`. Firma inválida → `received:false` (ya cubierto offline).

---

## 9. Despliegues mínimos Render

| # | Destino | Contenido | Justificación |
|---|---------|-----------|---------------|
| 1 | **IT-01** (único inicial) | Código E.9.3+E.9.4 + migrate deploy ambas migraciones + env trial IT | Técnicamente seguro combinar |
| 2 | IT-01 restore | Env/webhook off post-ventana | Restauración |
| — | IT-02 | **No** sin justificación + auth | Validar individualmente después |

---

## 10. Activación temporal webhook E9 y restore

1. Confirmar Sandbox→prod webhook **disabled**.  
2. Añadir eventos §4 en E9 (manual).  
3. Enable E9 solo en ventana execute.  
4. Al cerrar: pending deliveries = 0; disable E9; cancelar fixtures `dq_e9_run_id`; **no** replay a prod; `restore-resume`.  
5. No restaurar webhook histórico a prod hasta confirmar 0 recursos E9 activos y 0 replay.

---

## 11. Protección históricos

Cleanup solo si `metadata.dq_e9_run_id` = run actual + ownership verificado + email `e9.*@it.drinkquest.invalid`. Legend/historicos sin metadata e9 → **protegidos**.

---

## 12. Recuperación ante fallos parciales

1. Dedup: eventos `failedAt` permiten reentrega Stripe.  
2. Reserva trial TTL 2h: abandonos liberan elegibilidad.  
3. `restore-resume` + cancel fixtures por run ID.  
4. Si migrate a medias: no editar migraciones aplicadas; continuar con status/deploy repair autorizado.

---

## 13. Probes E.7/E.8

**Confirmado:** retirar probes temporales E.7/E.8 **antes** de producción.

---

## 14. Impactos Android / web comercial (solo documentados)

| Superficie | Necesidad |
|------------|-----------|
| Checkout trial | UX “30 días / PM requerido / sin cobro inicial” |
| Cambio de plan en trial | Confirmar sin cobro; no mostrar prorrateo |
| Cancel en trial | Copy distinto a cancel_at_period_end |
| Estados | Mostrar gracia vs primer rechazo vs upgrade pendiente |
| Explorer | Ocultar creación de promociones comerciales |
| Admin | UI excepción trial (motivo + vigencia) |

Sin cambios de código Android/web en esta fase.

---

## 15. Decisiones técnicas pendientes (no arbitrarias)

1. **Identidad post hard-delete:** sin RFC/taxId; clave = `hash(googlePlaceId)` si existe, si no `hash(barId)`. Recrear bar sin mismo `googlePlaceId` puede eludir el límite — **limitación documentada**, no “resuelta” con PII extra.  
2. **IVA (DEC-09):** pendiente contador.  
3. **Account pin `acct_…`:** pendiente propietario.  
4. **¿Test Clocks obligatorios en execute?** recomendados; alternativa: clock de prueba inyectable solo en IT (no bypass prod).  
5. **Checkout interactivo / 3DS:** escenarios T1/T11–T13 pueden requerir PM test + evidencia Dashboard diferenciada de mocks.  
6. **¿Registro local TRIAL vs trial Stripe:** coexisten; consumo comercial solo al confirmar Stripe `trialing`.

---

## TRIAL — resumen implementación

| ID | Implementación |
|----|----------------|
| TRIAL-01 | Default `BAR_TRIAL_DAYS=30` |
| TRIAL-02 | Cualquier plan en Checkout |
| TRIAL-03 | `payment_method_collection=always` + `trial_period_days`; sin cargo inicial |
| TRIAL-04 | Elegibilidad + excepción admin un uso; reserva ≠ consumo |
| TRIAL-05 | Update en `trialing` con `proration_behavior=none`; `trial_end` Stripe |
| TRIAL-06 | `shouldStartGrace` false desde TRIAL → PAST_DUE sin gracia |
| TRIAL-07 | Cancel inmediato en trial sin invoice |

Feature flag: `BAR_TRIAL_ENABLED` **default false** (no prod).

### Retención datos elegibilidad

| Dato | Finalidad | Retención |
|------|-----------|-----------|
| `eligibility_key` (hash) | Un trial por negocio | Mientras exista fila CONSUMED / política ops |
| `source_bar_id_hash` | Auditoría sin UUID en claro | Alineada a elegibilidad |
| Excepción admin (motivo, adminId, fechas) | Auditoría | Estándar admin / 90d recomendado |
| Sin PAN / sin PII de tarjeta | — | Nunca en DrinkQuest |

---

## Matriz live consolidada

- **T1–T15** trial (este documento / prep).  
- **A–I** E.9.3 (upgrade, downgrade, gracia, webhooks, cleanup).  
- Execute: sigue lanzando `e9_live_not_enabled_in_this_window` hasta auth + unlock del runner.
