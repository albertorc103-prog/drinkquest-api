# Informe de cierre — Fase 2.3

Validación integral USER/BAR/ADMIN antes de integración web.  
**Producción no modificada.** Sin push, deploy, DNS, migraciones prod, Stripe real ni Fase 3.

Fecha: 2026-11-30.

---

## 1. Validación conjunta USER / BAR / ADMIN

| Rol | Resultado |
|-----|-----------|
| USER | Hard delete 2.1 intacto; dispatcher sin regresión |
| BAR | Cierre comercial + hard delete titular (2.2) intacto |
| ADMIN | 403 en autoservicio |

Migraciones: `120000` → `140000` (orden obligatorio). Codebase requiere **ambas** antes de deploy.

---

## 2. Backend modificado

- `reservation.mapper.ts` — `userId` null explícito
- `storage-deletion.service.ts` — no COMPLETED si ABANDONED; `requeueJob`
- `subscription-cancellation.service.ts` — `requeueJob`
- `admin-account-deletion.controller.ts` + `admin.module.ts`
- docs: web contract, outbox ops, este informe
- `account-deletion.integration.spec.ts` consolidado

---

## 3. Android modificado

- `DeleteAccountResponse` / `DeleteAccountResult` + API tipada
- `BarReservationDto.userId: String?`
- Copy confirmación USER/BAR
- `clearAccountScopedPreferences` (geofence prefs / badges; conserva sonido)
- `place_geofence_cooldown` clearAll
- `LocalUserProgressCleaner` + geofences
- `ApiAuthRepository`: disconnect Socket.IO en borrado

---

## 4. Compatibilidad APK existente

- `deleted: true` sigue siendo el contrato mínimo.
- `purgeStatus` ampliado: Gson/Retrofit lo acepta.
- `userId` null en reservas: **APK antigua** con `userId: String` no-null puede fallar en listas BAR con comensales eliminados → actualizar APK (esta fase). Transición: desplegar app junto al backend.

---

## 5. Limpieza sesión / Room / DataStore / geofences

Tras delete: FCM unregister, token clear, session clear, wipe Room progreso, clear prefs de cuenta, remove geofences, disconnect chat. Sonido de dispositivo se conserva.

---

## 6. Estado real de Stripe

- Checkout + webhooks + sync **funcionales** (si hay keys).
- Cancel outbound **no implementado** (outbox → `BLOCKED_AWAITING_POLICY`).
- Credenciales: names only (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, price IDs, `STRIPE_CANCEL_ENABLED`).

---

## 7. Cancelaciones comerciales

Local siempre. Externo: job persistente bloqueado hasta política. Web no debe decir “suscripción cancelada en Stripe” si `purgeStatus` ∈ {subscription_pending, pending}.

Propuesta definitiva: ver `ACCOUNT_DELETION_OUTBOX_OPS.md`.

---

## 8. Outbox

Claim/backoff/idempotencia OK. Fix: audit no COMPLETED con ABANDONED. Admin list/retry. Retención 90d recomendada (docs).

---

## 9. Pruebas backend

- Unitarias relacionadas: **73 PASS** (1 skipped = IT PG).
- `npx nest build`: OK.

---

## 10. Pruebas Android

- `:app:compileDebugKotlin`: OK (sin suite instrumentada dedicada en esta fase).

---

## 11–12. IT PostgreSQL

Suite preparada, **no ejecutada**. Requisitos en `ACCOUNT_DELETION_INTEGRATION.md` (DB aislada en nube, migrate deploy, `ACCOUNT_DELETION_IT=1`). **Obligatoria antes de deploy definitivo.**

---

## 13. Contrato web

`docs/ACCOUNT_DELETION_WEB_CONTRACT.md` — para `/eliminar-cuenta`. Web **no** modificada.

---

## 14. Despliegue / recuperación

1. Backup PG  
2. migrate `120000` + `140000`  
3. Deploy API  
4. Publicar APK con `userId` nullable  
5. CORS `drinkquest.app`  
6. No `STRIPE_CANCEL_ENABLED` sin política  
7. Rollback binario ≠ deshacer hard deletes / archivos / estado Stripe  

---

## 15. Riesgos / decisiones pendientes

- Cancelación Stripe real y prorrateo  
- Reembolsos reservas  
- Purge automático audits/jobs  
- APK vieja + `userId` null  
- IT PG pendiente  

---

## 16. Confirmación

Producción intacta. Sin Fase 3.

**Fin Fase 2.3 — esperar autorización.**
