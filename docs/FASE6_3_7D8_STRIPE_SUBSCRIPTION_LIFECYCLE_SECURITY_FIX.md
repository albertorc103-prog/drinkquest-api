# FASE 6.3.7D.8 / D.8.1 — Seguridad del ciclo de vida Stripe (`SEC-7A-21`)

**Fecha:** 2026-12-08  
**Fases:** `6.3.7D.8` implementación · `6.3.7D.8.1` cierre adversarial + commit local  
**Hallazgo:** `SEC-7A-21`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `db48ccc1f7dab783003e5ad62df453b03c2b42ec`  
**Estado:** cierre local autorizado (sin merge / push / deploy).

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7d8-backend-20261207-234651\` |
| Bundle SHA-256 | `2E4CADA2F60B6022CE5206287C50249F753EDAF97350CD778903A0DE11C35C96` |
| HEAD baseline | `db48ccc` |
| Nota | Acta D.7.1 post-commit **excluida** del commit SEC-7A-21 |

---

## 2. Diagnóstico (confirmado)

Cambio de plan vía Checkout creaba Subscription nueva; webhooks de la sub vieja pasaban B.1 y podían clobber estado local. Sync sin session elegía “cualquier active”.

---

## 3. Corrección definitiva (D.8.1)

| Control | Comportamiento |
|---------|----------------|
| Update in-place | `subscriptions.update` con `items: [{ id, price }]` — **conserva** `subscriptionId`; no agrega ítems |
| Primera contratación | Checkout Session si no hay sub adoptable |
| Adoptar pendiente | Lista customer; `incomplete`/`active`/`trialing`/`past_due` → update, no segundo Checkout |
| Duplicados preexistentes | Log `stripe_duplicate_subscriptions_detected`; adopta una; **no cancela** |
| Titularidad B.1 | Intacta (session/customer/metadata) antes de update/sync |
| Pin | Eventos de otra `sub.id` → skip salvo `allowSubscriptionReplace` (checkout.completed / session propia) |
| Out-of-order misma sub | Watermark Redis `event.created`; eventos más viejos no revierten |
| Concurrencia | Gate por proceso **+** lock Redis `SET NX` (`dq:stripe:co:lock:v1:`) → 409 si ocupado |
| Idempotencia Stripe | `idempotencyKey: dq-plan:{barId}:{subId}:{priceId}` |
| Fallo parcial | Update OK + mutate PG fail → 409 recuperable; **sin** Checkout nuevo |
| Flags cancel | `STRIPE_CANCEL_*` intactos |

### Facturación (parámetros efectivos)

| Parámetro | En código | Efecto real |
|-----------|-----------|-------------|
| `proration_behavior` | **Omitido** | Default de la **cuenta Stripe** (suele crear prorrateos/cargos) |
| `payment_behavior` | **Omitido** | Default cuenta (puede requerir autenticación / dejar `past_due`/`incomplete`) |
| `billing_cycle_anchor` | **Omitido** | Sin reset de ciclo en código |
| Beneficios | Solo `ACTIVE`/`TRIAL` | `incomplete`/`past_due` → QR/promo off |

**No se afirma** que omitir prorrateo custom = ausencia de cargos.

### Compatibilidad Android 2.0.6 (solo lectura)

| Campo | Contrato | Post-fix |
|-------|----------|-----------|
| `checkoutUrl` | `String` requerido | HTTPS Checkout **o** deep link `drinkquest://…?status=success` |
| `sessionId` | `String` **no-null** | Checkout real = `cs_…`; update in-place = **`""`** (no `null`) |
| `plan` | `String` | Sin cambio |
| Flujo update | `openUrl(checkoutUrl)` → deep link → `ON_RESUME` sync sin `session_id` | Pin local |

Sin cambios Android. Sin nuevas políticas económicas.

---

## 4. Archivos SEC-7A-21

- `src/modules/payments/bar-stripe-checkout.service.ts` (+ spec)
- `src/modules/payments/stripe-subscription-sync.service.ts` (+ spec)
- `src/modules/payments/stripe-webhook.controller.ts` (+ spec)
- `docs/FASE6_3_7D8_STRIPE_SUBSCRIPTION_LIFECYCLE_SECURITY_FIX.md`

---

## 5. Resultados de prueba

| Suite | Resultado |
|-------|-----------|
| Focales Stripe/B.1/cancel | **106 PASS** (6 suites) |
| Regresión D.1–D.8 | **463 PASS** (41 suites) |
| Suite completa | **949 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| Prisma validate | **PASS** |
| TypeScript (`tsc --noEmit`) | **PASS** |

**E/F — Stripe Test Mode real:** pendiente.

---

## 6. Riesgos / limitaciones

1. Duplicados Stripe **ya existentes** no se cancelan (requiere política + `STRIPE_CANCEL_IMPLEMENTED`).  
2. Defaults de prorrateo/pago = Dashboard Stripe.  
3. Si Redis no `ready`, lock multi-instancia se omite (queda gate local).  
4. Watermark out-of-order depende de Redis.  
5. Validación E/F Test Mode pendiente.

---

## 7. Estado Git

Commit local exclusivo SEC-7A-21. Acta D.7.1 modificada **fuera** del commit. Sin merge/push/deploy.
