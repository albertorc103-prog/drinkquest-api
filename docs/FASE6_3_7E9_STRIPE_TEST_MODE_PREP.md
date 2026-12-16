# FASE 6.3.7E.9 — Preparación Stripe Test Mode

**Fecha:** 2026-12-15  
**Backend:** `integration/cloud-it` @ `cb705351bb458749d507e3e89f29a9182c91a2fc`  
**Precondición:** E.8 cerrado (`docs/FASE6_3_7E8_CLOSURE.md`)  
**Estado E.9:** DIAGNÓSTICO + automatización E.9.1 preparada — **sin operaciones Stripe reales aún**  
**Continuación:** `docs/FASE6_3_7E9_1_STRIPE_AUTOMATION_PREP.md`

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Aprobación E.8 | Recibido; E.8 cerrado |
| 2 | Documentación | Recibido |
| 3 | Inicio E.9 diagnóstico | Recibido |
| 4 | Preparación de pruebas | Recibido |
| 5 | Restricciones | Recibido y respetado |

## 1. Diagnóstico del módulo Stripe

### 1.1 Arquitectura

```
App BAR → POST /api/v1/bars/subscription/checkout
       → Stripe Checkout (alta) | subscriptions.update (cambio plan)
       → deep link → POST /bars/subscription/sync
Stripe → POST /api/v1/webhooks/stripe → StripeSubscriptionSyncService
       → BarSubscriptionService.mutate (+ eventos)
```

| Pieza | Archivo |
|-------|---------|
| Cliente | `src/modules/payments/stripe.service.ts` |
| Checkout / plan change | `src/modules/payments/bar-stripe-checkout.service.ts` |
| Webhook | `src/modules/payments/stripe-webhook.controller.ts` |
| Sync persistencia | `src/modules/payments/stripe-subscription-sync.service.ts` |
| Ownership | `src/modules/payments/stripe-ownership.util.ts` |
| Price ↔ plan | `src/modules/payments/stripe-plan.util.ts` |
| Bar cerrado | `src/modules/payments/bar-commercial-state.util.ts` |
| Planes MXN | `src/modules/subscriptions/subscription-plan.util.ts` |
| Cancel outbox | `src/modules/subscriptions/subscription-cancellation.service.ts` |
| Delete BAR | `src/modules/users/bar-account-deletion.service.ts` |
| Ops | `docs/STRIPE_SETUP.md` |

### 1.2 Planes comerciales (código; no crear precios aún)

| Plan comercial | Enum interno | MXN/mes (`subscriptionPlanPriceMxn`) | Env Price ID |
|----------------|--------------|--------------------------------------|--------------|
| Explorer | `EXPLORER` | **499** | `STRIPE_PRICE_EXPLORER` |
| Mixologist | `INTERMEDIATE` (alias `MIXOLOGIST`) | **1000** | `STRIPE_PRICE_INTERMEDIATE` |
| Legend | `LEGEND` | **1500** | `STRIPE_PRICE_LEGEND` |

Los Price IDs viven solo en env. **No crear ni modificar precios en esta fase de prep.**

### 1.3 Implementado vs gaps

| Tema | Estado |
|------|--------|
| Checkout 1ª suscripción | Implementado (`createCheckoutSession`) |
| Cambio de plan in-place | Implementado (`tryUpdateExistingSubscription`) |
| Anti-duplicados / pin sub | Parcial: adopta + log; **no cancela** duplicados Stripe preexistentes |
| Idempotencia checkout/update | Keys `dq-plan:…` / `dq-plan-meta:…` |
| Webhook + firma | `constructEvent(rawBody, signature, secret)` |
| Eventos OOO | Watermark Redis por `event.created` (si Redis down → sin anti-OOO) |
| Dedup por `event.id` | **No** hay store de event id |
| Customer/sub/bar | 1:1 en PG + ownership SEC-7A-01 |
| Cancelación saliente Stripe | **Gap:** `BLOCKED_AWAITING_POLICY` / sin `subscriptions.cancel` real |
| Delete BAR + Stripe | Bloqueo 409 + asistencia |
| Reactivación bar cerrado | `mutateIfBarCommerciallyOpen` / `stripe_closed_bar_skip` |
| Concurrencia checkout | Lock Redis NX + gate in-process |
| Fallo PG post-update Stripe | 409 / webhook reintento Stripe |
| **Prorrateo / `payment_behavior` / `billing_cycle_anchor`** | **Omitidos a propósito** → defaults de cuenta Stripe (**DEC abierta**) |
| Runner IT Stripe live | **Ausente** (solo unit mocks + guard `sk_live_`) |

### 1.4 Env vars (nombres; sin valores)

Obligatorias Test Mode:

- `STRIPE_SECRET_KEY` (`sk_test_…` únicamente)
- `STRIPE_WEBHOOK_SECRET`
- `STRIPE_PRICE_EXPLORER` / `STRIPE_PRICE_INTERMEDIATE` / `STRIPE_PRICE_LEGEND`
- `STRIPE_CHECKOUT_SUCCESS_URL` / `STRIPE_CHECKOUT_CANCEL_URL`

Relacionadas (no activar cancel live sin decisión):

- `STRIPE_CANCEL_ENABLED` / `STRIPE_CANCEL_IMPLEMENTED`
- `BAR_HARD_DELETE_ALLOW_STRIPE_LINKED`
- `DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER` (permanece `1` en IT)
- Redis (`REDIS_URL`) para lock + watermark

### 1.5 Endpoints

| Método | Ruta |
|--------|------|
| POST | `/api/v1/bars/subscription/checkout` |
| POST | `/api/v1/bars/subscription/sync` |
| GET | `/api/v1/bars/me/access` |
| POST | `/api/v1/webhooks/stripe` |
| POST | `/api/v1/users/me/bar-deletion-assistance-request` |
| POST | `/api/v1/users/me/delete` (bloqueado si Stripe linked) |

Eventos webhook: `checkout.session.completed`, `customer.subscription.created|updated|deleted`, `invoice.paid`, `invoice.payment_failed`.

### 1.6 Decisiones comerciales abiertas (no asumir)

1. Política de **prorrateo** en cambio de plan.  
2. **`payment_behavior`** (p. ej. `default_incomplete` vs cobro inmediato) y SCA.  
3. **Ancla de ciclo** / fechas de facturación al cambiar plan.  
4. Cancelación saliente automática vs asistencia manual.  
5. Discrepancia Explorer promos (negocio “sin promos” vs código tope 3 — SEC-7A-20).

Documentar observaciones en Test Mode (E9-23) **sin** cambiar código hasta autorización.

## 2. Matriz agrupada E9 (integración)

### E9-A Configuración

| ID | Caso |
|----|------|
| E9-01 | Solo `sk_test_` / prices test / webhook → IT-01 |
| E9-02 | Firma webhook válida end-to-end |
| E9-03 | Preflight rechaza `sk_live_` |

### E9-B Alta (Checkout)

| ID | Caso |
|----|------|
| E9-10 | BAR sin sub → Checkout URL `cs_test_…` |
| E9-11 | Pago card test OK → `ACTIVE` + IDs en PG |
| E9-12 | Deep link + `POST …/sync` session propia |
| E9-13 | Session ajena / malformada → rechazo |
| E9-14 | Pago rechazado (card test fail) → sin ACTIVE indebido |

### E9-C Cambio de plan

| ID | Caso |
|----|------|
| E9-20 | Explorer→Mixologist in-place; mismo `stripeSubscriptionId` |
| E9-21 | Reintento mismo price → idempotente |
| E9-22 | Sub `canceled` → fallback Checkout nuevo |
| E9-23 | Observar invoice/prorrateo con **defaults cuenta** (solo documentar) |

### E9-D Duplicados / concurrencia / OOO

| ID | Caso |
|----|------|
| E9-30 | Doble checkout concurrente → 409 / serialización |
| E9-31 | IT-01 + IT-02 mismo bar (si aplica) |
| E9-32 | Webhook sub antigua tras pin → `pin_skip` |
| E9-33 | Eventos fuera de orden → watermark |
| E9-34 | Duplicados active en customer → log + adopta uno |

### E9-E Webhooks / persistencia

| ID | Caso |
|----|------|
| E9-40 | Firma inválida → sin mutate |
| E9-41 | `invoice.payment_failed` → `PAST_DUE` |
| E9-42 | `invoice.paid` recuperación → `ACTIVE` (bar abierto) |
| E9-43 | Fallo PG en mutate → Stripe reintenta; sync recupera |

### E9-F Delete / cierre / cancel

| ID | Caso |
|----|------|
| E9-50 | Delete BAR con Stripe → 409 + asistencia |
| E9-51 | Webhook post-cierre → `stripe_closed_bar_skip` |
| E9-52 | `isActive=false` temporal + paid → sí sync (no cierre definitivo) |
| E9-53 | Carrera delete ↔ webhook |
| E9-54 | Outbox cancel → `BLOCKED_AWAITING_POLICY` (flags off) |

### E9-G Planes / entitlements / CLEAN

| ID | Caso |
|----|------|
| E9-60 | Price IDs → EXPLORER / INTERMEDIATE / LEGEND |
| E9-61 | Alias MIXOLOGIST / BASIC / PRO |
| E9-62 | Entitlements QR/promo/special drinks |
| E9-CLEAN | Teardown customers/subs test; retirar secrets temporales; workers cancel siguen off; HTTP 200; prod intacta |

## 3. Plan de ejecución (agrupado; mínimo despliegue)

### Fase 0 — Manual Dashboard (tú; una sola pasada)

Ver §4. Sin tocar código ni Render todavía.

### Fase 1 — Prep offline (agente, sin Stripe live)

- Script `fase6-3-7e9-stripe-*` (offline + live gated) reutilizando guards E.4–E.8 (`sk_live_` deny, IT-only hosts, fixture emails, cleanup on error).
- Fixtures: owner BAR de prueba `e9.{run}.{slot}@it.drinkquest.invalid` (o convención alineada).
- No workers globales; cancel worker permanece disabled.

### Fase 2 — Config IT (requiere autorización Render)

| Opción | Cuándo | Deploys |
|--------|--------|---------|
| A — Solo env + webhook | Código Stripe ya en SHA IT | **1** redeploy/restart IT-01 (y IT-02 solo si debe compartir env de prices; preferible ambas alineadas en prices test) |
| B — + runner/código E9 | Si se publica automatización nueva | **+1** deploy tip autorizado |

**Mínimo estimado: 1 deploy** (sync env test en IT). **Típico: 1–2.** IT-02 solo si se necesita E9-31 o parity de prices; no mutar prod.

Combinar en un solo cambio de env cuando sea seguro: `STRIPE_*` test + webhook secret + prices, luego un deploy efectivo.

### Fase 3 — Live agrupada (autorización explícita)

Orden: E9-A → B (alta Explorer) → C (upgrade) → D → E → F → G → CLEAN.  
Pagos solo tarjetas **test**. Sin `sk_live_`. Sin cargos reales.

### Fase 4 — Restauración

- Cancelar/archivar subs/customers test en Dashboard o API test.
- Retirar secrets temporales locales.
- Confirmar `STRIPE_CANCEL_*` off; workers off; prod intacta.
- Ante interrupción: cleanup fixtures + no dejar Checkout sessions huérfanas sin documentar.

## 4. Acciones manuales en Stripe Dashboard (Test Mode)

Agrupar en **una sesión** Test Mode:

1. Activar **Test mode** (toggle; no Live).  
2. Verificar moneda **MXN** en Business settings.  
3. **Product catalog:** confirmar o crear (solo si faltan) productos recurrentes mensuales:
   - Explorer — $499 MXN  
   - Mixologist — $1,000 MXN  
   - Legend — $1,500 MXN  
   Copiar `price_…` (no pegar en chat/logs).  
4. Anotar defaults de cuenta: proration, collection method, SCA (para E9-23; **no cambiar** sin decisión).  
5. **Developers → Webhooks → Add endpoint** (IT-01):  
   `https://drinkquest-api-integration-test-01.onrender.com/api/v1/webhooks/stripe`  
   Eventos: los cinco de `STRIPE_SETUP.md`.  
6. Copiar **Signing secret** → preparar `STRIPE_WEBHOOK_SECRET` (solo env local/Render IT; no commit).  
7. Confirmar API key test `sk_test_…` (Developers → API keys).  
8. Tarjetas a usar en E9: `4242…` éxito; series fail según docs Stripe para E9-14/E9-41.  
9. **No** crear productos Live. **No** apuntar webhook a producción. **No** activar cancel flags.

## 5. Credenciales / fixtures necesarios

| Ítem | Uso |
|------|-----|
| `STRIPE_SECRET_KEY` test | API |
| `STRIPE_WEBHOOK_SECRET` IT | Firma |
| Tres Price IDs test | Planes |
| Cuenta BAR fixture IT | Checkout |
| Redis IT | Locks / watermark |
| Deep links success/cancel | Ya documentados en STRIPE_SETUP |

## 6. Relación con probes E.7/E.8

E.9 no requiere los probes FCM/R2. Siguen siendo **requisito de retiro antes de producción** (acta E.8 §6). No reactivar Firebase ni tokens E.8 para Stripe.

## 7. Restricciones vigentes

Sin operaciones Stripe reales desde Cursor. Sin claves live. Sin cargos reales. Sin modificar productos/subs de producción. Sin Render/Android/rama sin autorización. Sin commit/push/deploy sin GO. Sin repetir E.1–E.8. Sin infra local ni workers globales.

## 8. Siguiente GO sugerido

1. Completar §4 Dashboard (manual).  
2. Autorizar publicación del runner E9 offline + (opcional) env IT.  
3. Autorizar ejecución live de la matriz §2.
