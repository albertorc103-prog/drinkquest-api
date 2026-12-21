# E.9.19.1 — R1 confirmado: gracia de renovación dependiente del orden de eventos (corrección)

Run analizado: `322b68b6` (E.9.19). Resultado: upgrade-fail `STRIPE_OBSERVED_PENDING_DRINKQUEST_E2E`,
first-charge-fail PASS (`canApprove=true`), renewal-grace `FAIL_R1_GRACE_NOT_STARTED`, cleanup PASS
(3 BAR borrados, cero residuos), global FAIL. IT-01, IT-02 y producción intactos; webhooks DISABLED.

## 1. Evidencia preservada (NO se repite)

`first-charge-fail` (E9-T12/T13) es evidencia válida: primer cobro rechazado => `PAST_DUE`,
`commercialState=FIRST_PAYMENT_REJECTED`, sin gracia (`graceStartedAt/EndsAt=null`), sin QR; pago confirmado =>
`ACTIVE/PAID_ACTIVE`, QR restaurado, gracia limpia; alineación DrinkQuest-Stripe OK en ambos puntos.
Los archivos del run no se modifican (`e9-10-2-integral-results.json` SHA-256
`63E19B899EE95B2B01F0DE060236C432D77F7C905E4F592EE3964A854845BB7E`). El addendum
`e9-19-1-analysis.json` queda junto al run. El runner rechaza `first-charge-fail` en
`DRINKQUEST_IT_E9_19_ONLY_SLOTS` (ya aprobado).

## 2. Causa raíz R1 (confirmada)

Eventos de la renovación en el run, en este orden (mismo segundo):

1. `customer.subscription.updated` (status `past_due`) -> `applyStripeSubscription` fija local `PAST_DUE`.
2. `invoice.payment_failed` (`billing_reason=subscription_cycle`) -> `markPastDue` leía
   `previousLocalStatus=PAST_DUE`; `shouldStartGrace` solo iniciaba gracia desde `ACTIVE`, de modo que
   devolvía `false` y nunca se creaba `graceEndsAt`.

La política de gracia dependía de cuál evento llegaba primero (Stripe no garantiza orden). Con
`payment_failed` primero el resultado era correcto; con `subscription.updated` primero no.

## 3. Causa de `upgrade-fail` pendiente (diagnóstico)

Defecto de backend + hueco de evidencia del runner, ambos corregidos:

- Backend: `markPastDue` forzaba `PAST_DUE` ante un `payment_failed` con `billing_reason=subscription_update`
  aunque Stripe mantenía la suscripción `active` con `pending_update` (upgrade no aplicado; el acceso debe
  seguir en EXPLORER). Ahora `markPastDue` no cambia estado si la suscripción Stripe está `active`,
  `trialing` o `canceled` (`stripe_payment_failed_no_state_change`).
- Runner: el primer poll pasó en 199 ms, antes de que llegaran los webhooks; la relectura de estabilidad de 10 s
  falló pero no se persistía. Ahora hay 5 relecturas cada 5 s y `stabilityReads` queda en el resultado.
- Límite: el estado posterior de upgrade-fail no se persistió en 322b68b6; el diagnóstico es de alta confianza
  por código y reproducción en test, no por observación directa.

## 4. Corrección (backend, sin migraciones, sin llamadas nuevas a Stripe)

- `stripe-commercial-policy.util.ts`: `shouldStartGrace` acepta `hasPriorPaidPeriod`. Desde `ACTIVE` inicia
  gracia (como antes). Desde `PAST_DUE` (sin gracia previa) inicia gracia solo con evidencia de periodo
  pagado previo (`true`); con `false`/`null`/ausente no. `subscription_create|update|manual` nunca inician.
- `stripe-subscription-sync.service.ts`:
  - `hasPriorPaidPeriod(subscriptionRowId)`: existe un `BarSubscriptionEvent` con `actorSource='stripe'` y
    `newStatus=ACTIVE` (transición a ACTIVE dirigida por Stripe). Un trial con factura de importe cero NO
    cuenta (el trial no genera transición a ACTIVE). Ante error de BD devuelve `null` (sin gracia, fail-closed).
  - `markPastDue`: ignora eventos sobre suscripción local `CANCELED` de la misma sub y los de estado Stripe
    `active|trialing|canceled`; `stickyGraceWindow` mantiene la ventana existente.
  - `applyStripeSubscription`: un webhook antiguo/no `canceled` no reactiva una suscripción local `CANCELED`
    (`stripe_webhook_canceled_terminal_skip`).

## 5. Política comercial (sin cambios, ahora independiente del orden)

| Caso | Resultado |
| --- | --- |
| Primer pago rechazado (trial -> cobro) | `PAST_DUE`, sin gracia (`FIRST_PAYMENT_REJECTED`) |
| Renovación rechazada tras periodo pagado | gracia 7 días (`RENEWAL_GRACE`), cualquier orden de eventos |
| Reintentos / duplicados | no prolongan ni reinician la gracia |
| Pago confirmado | `ACTIVE`, acceso restaurado, gracia limpia |
| Evento antiguo con sub cancelada | no reactiva |
| Factura trial de 0 | no prueba periodo pagado previo |

## 6. Pruebas de regresión

`src/modules/payments/stripe-renewal-grace-order.spec.ts` (19 tests, harness con estado): ambos órdenes de
eventos, duplicados y reintentos (ambos órdenes), evento antiguo (watermark y cancelada), primer cobro en ambos
órdenes (sin gracia), trial de importe cero, renovación, recuperación, upgrade rechazado sin cambio de estado,
fallo del lookup de evidencia. Antes de la corrección fallaban 10 de los 18 tests iniciales (el 19.º, fail-closed, se añadió después); ahora pasan 19/19. Además
`stripe-commercial-policy.util.spec.ts` (regla con evidencia) y ajustes en `stripe-subscription-sync.service.spec.ts`.

## 7. Límites conocidos (declarados)

- Si el handler de `payment_failed` falla (se responde 200, sin reintento de Stripe), una renovación en el
  orden sub-primero quedaría `PAST_DUE` sin gracia (fallo de handler, no de orden).
- En el orden sub-primero hay un intervalo de ~1 s en `PAST_DUE` antes de iniciarse la gracia.
- La evidencia de periodo pagado es una transición a ACTIVE por Stripe: una sub 100% descuento que pase directa
  a activa contaría como pagada (caso borde).
- **Día 8 de la gracia: PENDIENTE** (`REQUIRES_APP_CLOCK_DEPLOY`); no aprobado.

## 8. Plan (NO ejecutado) de despliegue IT-01 y revalidación selectiva

Requiere autorización posterior del owner (push + deploy). Solo IT-01; IT-02 y producción intactos; sin crear
recursos hasta la ejecución autorizada; webhooks y workers se habilitan solo en la ventana autorizada.

1. Publicar (tras autorización) el SHA del backend corregido en `integration/cloud-it` (fast-forward).
2. `-Mode predeploy-ro` y `-Mode deploy-it01-only` con `DRINKQUEST_IT_E9_10_DEPLOY_IT01_AUTHORIZED=1` y
   `DRINKQUEST_IT_E9_TARGET_SHA_IT01=<SHA backend corregido>`.
3. `-Mode e9-19-preflight` (solo GET) y, con permisos Stripe confirmados en el Dashboard,
   `-Mode e9-19-execute` con `DRINKQUEST_IT_E9_19_ONLY_SLOTS=upgrade-fail,renewal-grace`
   (first-charge-fail NO se repite).
