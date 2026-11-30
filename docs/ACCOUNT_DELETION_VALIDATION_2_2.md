# Informe de cierre — Fase 2.2 (eliminación BAR)

**Producción no fue modificada.** Migraciones no aplicadas. Sin push, deploy, DNS, Android ni web.  
Fase 2.3 no iniciada. IT PostgreSQL de 2.1 siguen pendientes (requisito previo a prod).

Fecha: 2026-11-30.

---

## 1. Resumen de implementación

`POST /api/v1/users/me/delete` despacha por rol:

- **USER** — flujo 2.1 intacto.
- **BAR** — cierre comercial del `Bar` (conserva historial de terceros) + hard delete del titular.
- **ADMIN/SUPER_ADMIN** — 403.

Un solo `ownerUserId` en el esquema: no hay co-titulares; el local se cierra (no transferencia).  
Cancelación Stripe real **no ejecutada** (outbox + `BLOCKED_AWAITING_POLICY`).

---

## 2. Archivos modificados / añadidos

- `prisma/schema.prisma` — `Bar.ownerUserId` nullable SetNull; enums/outbox suscripción; auditoría ampliada
- `prisma/migrations/20261130140000_bar_account_hard_delete/`
- `src/modules/users/account-deletion.service.ts` — dispatcher
- `src/modules/users/bar-account-deletion.service.ts` *(nuevo)*
- `src/modules/users/bar-account-deletion.service.spec.ts` *(nuevo)*
- `src/modules/users/users.module.ts`, `users.controller.ts`, `users.service.ts`
- `src/modules/subscriptions/subscription-cancellation.service.ts` *(nuevo)*
- `src/modules/subscriptions/subscription-provider-cancellation.port.ts` *(nuevo)*
- specs de suscripción / account-deletion / storage
- `src/modules/qr/qr.service.ts` — rechaza redeem si bar cerrado
- `src/modules/payments/stripe-subscription-sync.service.ts` — webhooks no reactivan bares cerrados
- `src/modules/subscriptions/admin-subscriptions.service.ts` — tipado nullable
- `docs/ACCOUNT_DELETION_BAR.md`, este informe

---

## 3. Prisma / migraciones preparadas

`20261130140000_bar_account_hard_delete`:

- `bars.owner_user_id` NULL + `ON DELETE SET NULL`
- `AccountDeletionStatus.SUBSCRIPTION_PENDING`
- columnas `account_role`, `former_bar_id` en auditoría
- tabla `subscription_cancellation_jobs`

**No aplicada a producción.**

---

## 4. Flujo de eliminación BAR

Ver `ACCOUNT_DELETION_BAR.md`. Orden: revoke → cierre comercial → cancel local + outbox → wipe personal → `ownerUserId=null` → hard delete User → notificaciones reservas.

---

## 5. Tratamiento de suscripciones

| Paso | Acción |
|------|--------|
| Local | `CANCELED`, `qrEnabled/promoEnabled=false`, evento auditado |
| Stripe outbound | **No** — puerto bloquea; job `BLOCKED_AWAITING_POLICY` |
| Sin `stripeSubscriptionId` | Outbox COMPLETED inmediato |
| Webhook tardío | Fuerza cancelado/sin privilegios si bar cerrado |

---

## 6. Establecimientos y propietarios

- Soft-close: `isActive=false`, `deletedAt`, `phone=null`, `ownerUserId=null`.
- Conserva `businessName`, geo, logo/banner (historial / Quest Map como lugar sin operador DrinkQuest).
- No duplica Google Places (no hay `googlePlaceId` en schema).
- Co-owners: N/A (1:1).

---

## 7. QR

- `ACTIVE` → `EXPIRED` en cierre.
- Generación nueva bloqueada (`BarAccess` exige bar activo + owner).
- Redeem rechaza bar `deletedAt` / `!isActive`.
- Unlock histórico / XP / USED intactos.

---

## 8. Promociones, eventos, misiones

- Promos ACTIVE → PAUSED
- Special drinks / venue / rooftop ACTIVE → ARCHIVED
- Mission seasons ACTIVE → ENDED
- Menú `active=false`
- Bebidas materializadas en catálogo global **no** se borran
- Moderación admin intacta

---

## 9. Colecciones, XP, monedas, medallas

- `UserBarMedal`, unlocks, history, XP de **terceros**: conservados (Bar no se hard-deletea).
- Wipe solo del progreso personal del titular BAR.

---

## 10. Reservas

- Futuras PENDING/CONFIRMED → CANCELLED + notificación.
- Históricas conservadas (incl. PII de comensales).
- **Pendiente comercial:** anticipos/pagos de reservas — no hay política; no se reembolsa automáticamente.

---

## 11. Almacenamiento

- Solo keys personales del titular (`avatars/…`).
- Logo/banner/promotions/drinks comerciales **no** se encolan.

---

## 12. Revocación de sesiones

Reutiliza 2.1: denylist + clearRevoked en fallo TX + refresh wipe + WS force disconnect.

---

## 13. Pruebas ejecutadas

```
npx jest --testPathPattern="account-deletion|bar-account|access-revocation|storage-deletion|storage-key|subscription-cancellation|subscription-provider" --runInBand
```

**58 PASS** (1 skipped = IT PG). `npx nest build` OK.

Cobertura unitaria (mocks) alineada a requisitos 1–20 relevantes; concurrencia QR/webhooks cubierta en lógica + mocks, no en PG real.

---

## 14. Integración PostgreSQL pendiente

Además de checklist 2.1:

- Migración 2.2 sobre esquema con Bar+subscription+Stripe ids
- Hard delete BAR sin borrar UserBarMedal de terceros
- Owner null + register nuevo BAR ≠ reusa bar cerrado
- Webhook Stripe simulado post-cierre no reactiva
- QR ACTIVE expira; redeem falla

Requisitos: mismos que `ACCOUNT_DELETION_INTEGRATION.md` + flag; **sin DB aislada autorizada aún**.

---

## 15. Compatibilidad Android

- Mismo endpoint; `deleted: true` suficiente.
- `purgeStatus` ampliado (`subscription_pending`/`pending`) — Gson `Map` ignora.
- Sin cambios Android en esta fase.

---

## 16. Decisiones comerciales pendientes (no adoptadas)

1. **Cancelación real en Stripe** (cuándo, prorrateo, periodo pagado restante).
2. **Reembolsos / anticipos de reservas** Legend.
3. **Retención / retiro de logos** comerciales tras N días.
4. **Recontratación** del mismo slug/negocio cerrado (hoy: nuevo bar + slug distinto si colisión).
5. **Purge operativo** de jobs `BLOCKED_AWAITING_POLICY`.

---

## 17. Riesgos residuales

- Suscripciones Stripe pueden seguir activas en el proveedor hasta autorización.
- `purgeStatus` puede quedar `subscription_pending` indefinidamente (honesto).
- IT PG 2.1/2.2 no ejecutadas.
- Bar soft-closed sigue en backups con historial.

---

## 18. Estrategia de despliegue

1. Backup PG.
2. Migrar **2.1.1** y **2.2** (`migrate deploy`).
3. Deploy backend nuevo.
4. Verificar Redis, outbox storage, outbox subscription (jobs blocked esperados si hay Stripe ids).
5. No habilitar `STRIPE_CANCEL_ENABLED` sin política.
6. Rollback de binario ≠ deshacer hard deletes ni reabrir Stripe.

---

## 19. Confirmación

Producción **no** modificada. Sin cancelaciones Stripe reales. Sin Fase 2.3.

**Fin Fase 2.2 — a la espera de autorización.**
