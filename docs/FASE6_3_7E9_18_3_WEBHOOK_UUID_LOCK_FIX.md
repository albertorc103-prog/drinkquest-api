# E.9.18.3 — Corrección del bloqueo `FOR UPDATE` del BAR en el sync Stripe (uuid vs text)

Estado: corrección local validada offline. **No publicada, no desplegada.** La validación comercial live (sync-smoke)
sigue pendiente y los resultados offline no constituyen evidencia comercial live.

## 1. Resumen

Los webhooks Stripe llegaban y verificaban firma en IT-01, pero ninguno aplicaba cambios en PostgreSQL. Todas las rutas
de escritura de suscripción pasan por `StripeSubscriptionSyncService.mutateIfBarCommerciallyOpen`, que tomaba el bloqueo
del BAR con una consulta cruda sin cast. En PostgreSQL real esa consulta falla con `42883`, el handler captura el error,
marca el evento como fallido y responde HTTP 200, por lo que Stripe no reintenta y el fallo era invisible.

## 2. Evidencia (run `4b04932e`, IT-01, SHA live `dcde74494f1fead49151befa56ec7f195cf5fb41`)

| Evento | Tipo | Log `stripe_webhook_handler_failed` | Respuesta |
|---|---|---|---|
| `evt_1Up8OT3bZf7cqrTsDFrqKltH` | `customer.subscription.created` | 2026-12-21T15:20:58.021Z | POST 200 |
| `evt_1Up8OT3bZf7cqrTsJP5erNkq` | `invoice.paid` | 2026-12-21T15:20:58.129Z | POST 200 |
| `evt_1Up8Qw3bZf7cqrTsSVRBRvOI` | `customer.subscription.deleted` | 2026-12-21T15:23:30.327Z | POST 200 |

- Fixtures: `cus_Vqq4zITCd2GlZ8`, `sub_1Up8OR3bZf7cqrTsbdqLhzY0`, `metadata.barId=50ededdd-13ad-439b-b296-8e6ee94b18a6`.
- Mensaje (idéntico en los tres, sin datos sensibles):
  `Invalid prisma.$executeRaw() invocation: Raw query failed. Code: 42883. Message: ERROR: operator does not exist: uuid = text. HINT: No operator matches the given name and argument types. You might need to add explicit type casts.`
- `pending_webhooks=0` en Stripe; sin señales de firma inválida, rawBody, ownership, orphan, pin, closed_bar, dedup ni stale.
- La firma se verificó correctamente (el log de fallo del handler solo se emite después de `constructEvent`), por lo que
  `STRIPE_WEBHOOK_SECRET` de IT-01 **no** presentaba discrepancia. `render_vs_local=False` y `render_vs_endpoint=False` eran
  artefactos de valores ausentes (secretos locales/endpoint no aportados), no discrepancias. No se modificó ni rotó ningún secreto.
- El acceso del BAR permaneció en el trial local (`TRIAL/EXPLORER`): ningún evento se aplicó. El upgrade ACTIVE/EXPLORER →
  ACTIVE/LEGEND nunca llegó a ejecutarse (el gate de vinculación del runner bloqueó antes).

## 3. Causa raíz

`src/modules/payments/stripe-subscription-sync.service.ts`, `mutateIfBarCommerciallyOpen`:

```ts
await tx.$executeRaw`SELECT id FROM bars WHERE id = ${barId} FOR UPDATE`;   // antes
await tx.$executeRaw`SELECT id FROM bars WHERE id = ${barId}::uuid FOR UPDATE`; // después
```

`bars.id` es `uuid` (`@db.Uuid`); Prisma envía el parámetro como `text` y PostgreSQL no define `uuid = text`.
Introducido en `ad5c7b6` (2026-12-08, SEC-7A-22). Las pruebas unitarias no lo detectaban porque `$executeRaw` es un mock que
descarta el SQL. Alcance: webhook (`applyStripeSubscription`, `markPastDue`, `clearPendingUpgrade`) y `owner_sync`
(`syncSubscriptionFromStripe`, `cancelAtPeriodEnd`, upgrade/downgrade en `BarStripeCheckoutService`), pues todos convergen en
`mutateIfBarCommerciallyOpen`.

## 4. Corrección y prueba de regresión

- Cambio funcional: una línea (cast `::uuid`) + comentario. No se modificaron políticas comerciales.
- Pruebas añadidas en `stripe-subscription-sync.service.spec.ts` (describe «bloqueo FOR UPDATE del BAR tipado como uuid»):
  capturan la plantilla cruda de `tx.$executeRaw` y exigen `WHERE id = $1::uuid` y que ningún parámetro se compare con `=` sin cast.
  Rutas cubiertas: webhook activo, `owner_sync`, `customer.subscription.deleted` (canceled), `markPastDue`,
  `clearPendingUpgrade` y BAR cerrado tras el bloqueo (no escribe).
- **Antes de la corrección: 6 pruebas nuevas fallaban** (`SELECT id FROM bars WHERE id = $1 FOR UPDATE`; 38 existentes pasaban).
- **Después: 44/44 pasan.**

## 5. Auditoría de SQL crudo (UUID vs TEXT)

| Ubicación | Parámetro | Resultado |
|---|---|---|
| `stripe-subscription-sync.service.ts` | `bars.id = $1` | **Defecto, corregido** |
| `bar-mission-medal-bar-official.util.ts` | `bars.id = ${barId}::uuid` | OK (cast presente) |
| `bar-mission-medal-stats.service.ts` (2 consultas) | `season_id`/`bar_id` con `::uuid`; fechas, enteros, texto de zona | OK; ambas tienen `catch` que degrada a Prisma y enmascararía un fallo futuro |
| `pg_advisory_xact_lock(${number})` (auth, notifications, admin, account/bar-account-deletion, commercial-leads) | entero firmado de 32 bits | OK; el hard-delete de BAR en IT-01 (15:23:35) ejecutó este patrón en PostgreSQL real |
| `storage-object-lifecycle.service.ts` | `hashtext(${text})` | OK |
| `health.service.ts`, `SELECT 1` | sin parámetros | OK |
| `tools/bar-medal-db-check.mjs`, `scripts/audit-place-review-dupes.mjs` | `$1`/`$2` contra columnas text y `ANY($1::text[])` | OK |

Hallazgo accesorio (sin modificar): el repositorio contiene un árbol `backend/` anidado (snapshot de catálogo, commit `476a806`)
sin módulos de pagos; no contiene SQL afectado.

## 6. Validación (offline; no sustituye evidencia comercial live)

- Jest focalizado `stripe-subscription-sync.service.spec.ts`: 44/44 (antes: 6 fallos).
- Jest completo: 121 suites pasadas, 2 omitidas; 1125 pruebas pasadas, 12 omitidas (antes del cambio: 1119). Una primera
  ejecución mostró 1 fallo intermitente temporal en `sockets/chat-gateway-security.spec.ts` (expiración de token); pasó aislada
  (27/27) y en la repetición completa. No relacionado con esta corrección.
- `tsc --noEmit`, `prisma validate`, `migrate:check` (62 migraciones, solo verificación estática) y `nest build`: OK.
- Tooling E.9 offline: `it01-deploy-and-run.ps1 -Mode offline` (`OFFLINE_E9_10_OPS`, `OFFLINE_E9_17_AUTODEPLOY_GUARD`,
  `OFFLINE_E9_10_1_HTTP_COMPAT`, `OFFLINE_E9_10_3_STAGE_ISOLATION`, `OFFLINE_E9_11_4_RENDER_LOGS_RO`,
  `OFFLINE_E9_11_5_WEBHOOK_ENABLE_RO` = PASS), `E9_16_OFFLINE_TESTS_PASSED=69` (`commercialApproved=0`),
  `OFFLINE_E9_10_FINAL_REVALIDATION=PASS`, `OFFLINE_E9_10_2_INTEGRAL=PASS`. Son resultados offline y no son evidencia comercial live.

## 7. Pendiente (requiere autorización del owner)

1. Publicar por fast-forward sin force en `integration/cloud-it` y desplegar exclusivamente IT-01.
2. Repetir sync-smoke en una ventana nueva del webhook E9 (los eventos del run `4b04932e` no se reenvían).
3. Los dos webhooks deben permanecer deshabilitados fuera de la ventana de prueba.
