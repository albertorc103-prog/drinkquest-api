# Eliminación definitiva de cuentas BAR (Fase 2.2)

## Resumen

`POST /api/v1/users/me/delete` (mismo endpoint) despacha por rol:

| Rol | Efecto |
|-----|--------|
| USER | Hard delete personal (Fase 2.1) |
| BAR | Cierre comercial del local + hard delete del titular |
| ADMIN / SUPER_ADMIN | 403 |

## Flujo BAR

1. JWT + contraseña; advisory lock; denylist Redis + WS disconnect.
2. Cierre comercial: `isActive=false`, `deletedAt`, menú off, promos PAUSED, specials/events/rooftop ARCHIVED, seasons ENDED.
3. QR `ACTIVE` → `EXPIRED` (USED históricos intactos).
4. Suscripción local → `CANCELED` + QR/promo flags off; outbox `subscription_cancellation_jobs`.
5. Reservas futuras PENDING/CONFIRMED → CANCELLED + notificación a comensales.
6. Wipe personal del titular (chat/social/tokens); **no** Cascade del `Bar`.
7. `ownerUserId = null`, `phone = null`; hard delete `User`.
8. Outbox storage solo `avatars/` del titular (logo/banner/promos/drinks comerciales se conservan).

## Contrato

```json
{ "deleted": true, "purgeStatus": "completed" | "storage_pending" | "subscription_pending" | "pending" }
```

No se comunica `completed` si queda cancelación de proveedor pendiente o bloqueada por política.

## Suscripciones / Stripe

- Cancelación **local** siempre.
- Cancelación **real en Stripe: no ejecutada** en Fase 2.2 (`STRIPE_CANCEL_ENABLED` default off; puerto bloquea con `BLOCKED_AWAITING_POLICY`).
- Webhooks tardíos sobre bares cerrados no reactivan privilegios.

## Co-titulares

El esquema solo admite un `ownerUserId`. No hay transferencia: el local se cierra.

## Migración

`prisma/migrations/20261130140000_bar_account_hard_delete/` — **no aplicar a prod sin autorización**.

## Decisiones comerciales pendientes

Ver informe `ACCOUNT_DELETION_VALIDATION_2_2.md`.
