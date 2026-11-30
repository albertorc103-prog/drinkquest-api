# Informe de cierre — Fase 3.2 (consolidación del backend)

Fecha: 2026-11-30  
Rama: `integration/account-deletion`  
Base: `f0ef74e` (`main` / `origin/main`, **sin modificar**)  
Destino: `C:\Users\Beto\Documents\vesper\backend`  
B1 (solo lectura): `C:\Users\Beto\Documents\respaldo m.2\Proyectos\vesper\backend` @ `ad4643a`  
Respaldo verificado: `...\ _drinkquest_backups\fase3_1_20261130-104004` (bundles OK)

**No se ejecutó Fase 4. No push. No deploy Render. No migraciones a producción.**

---

## Resumen ejecutivo

Se consolidó el hard-delete USER/BAR (Fases 2.1–2.3 de B1) **encima** del historial B2 (`f0ef74e` + 25 commits posteriores), preservando funcionalidades B2 (places, medals, legend-medals, security `sv`, chat presence, etc.). El monolito Fase 1 de B2 (`executeDeletion` + cancelación Stripe síncrona) fue sustituido por el dispatcher B1 con outboxes, denylist Redis y cierre comercial BAR.

---

## Resguardo B2 pendiente (16 cambios)

Rama auxiliar: `backup/b2-pending-20261130` (también cherry-pickada en integración).

| Commit | Contenido |
|--------|-----------|
| `969e779` / `9892217` | Magazine Legend feed filter + ventana `endsAt` exclusiva + specs |
| `4ed4607` / `65856b9` | Migración `20261020154500_unpublish_magazine_demo_seeds` |
| `7599e2c` / `476a806` | Catálogo nested + audit place-reviews + Stripe Mixologist + seed tsconfig |

Excluidos a propósito:

- `backups/*.dump` (dumps locales; siguen untracked)
- Cambios falsos CRLF en `docs/FCM_SETUP.md` y feed nested (blobs idénticos)

---

## Estrategia de integración

1. Rama `integration/account-deletion` desde `f0ef74e` (main intacta).
2. Cherry-pick de los 3 commits de WIP B2.
3. Copia selectiva de assets B1 (servicios, specs, docs, migraciones) — **sin** sustituir carpetas ni tocar `backend/backend` nested.
4. Adaptación de schema/migraciones al estado B2 (FKs de `20260924180000` ya presentes).
5. Extensión de `wipeUserOwnedData` con modelos solo-B2: `placeVisit`, `placeReview`, `gamificationReward`, `uploadAsset`, `userNotificationPreferences`, `promotionAnalyticsEvent`, `report.reporterId`.
6. Cableado quirúrgico: JWT conserva `sv` + HS256; gateway conserva securityVersion; RealtimeHub.disconnectUser de B2 reutilizado.

---

## Conflictos y soluciones

| Conflicto | Solución |
|-----------|----------|
| B2 Fase-1 hard-delete vs B1 Fase 2.x | Se adopta B1 (purgeStatus, outbox, BAR comercial); se pierden cancelación Stripe síncrona y borrado de salas DIRECT |
| Migraciones B1 solapan FKs de `20260924180000` | Migraciones adaptadas: solo chat `sender_id` SetNull + tablas/enums nuevos; sin re-alter de bars/reservations/qr/reports |
| Schema B1 basado en `ad4643a` | Diff quirúrgico sobre schema B2 actual (~1700 líneas) |
| Wipe B1 sin places/rewards | Añadidos al portar |
| JWT B1 sin `sv` | Se mantiene validación B2 `sv` + denylist AccessRevocation |
| Chat gateway B1 vs B2 | Merge mínimo: denylist + disconnect handler; se conserva assert `sv` |
| Registro soft-delete reactiva en B2 | Sustituido por `assertEmailAvailableForRegistration` (no reactivación) |
| Contador histórico 73 tests | Suite portada = **61** `it()` (60 PASS + 1 skipped IT); mocks adaptados a modelos B2 |

---

## Migraciones

Históricas B2: **preservadas** (incluida `20260924180000_account_deletion_fks`).

Nuevas (adaptadas, **no aplicadas a prod**):

- `20261130120000_user_account_hard_delete` — enums storage/audit, `chat_messages.sender_id` nullable, `account_deletion_audits`, `storage_deletion_jobs`
- `20261130140000_bar_account_hard_delete` — `SUBSCRIPTION_PENDING`, `subscription_cancellation_jobs`, columnas audit BAR

También incorporada (WIP B2): `20261020154500_unpublish_magazine_demo_seeds`.

---

## Compatibilidad revisada (alto nivel)

| Área | Estado |
|------|--------|
| Auth / JWT `sv` | Conservado + denylist Redis |
| Chat / WebSockets | Anonimización sender; disconnect multi-instancia; salas DIRECT se conservan (cambio vs Fase 1 B2) |
| Reservas | USER: cancel/anonimiza propias; BAR: cancela futuras del local + notify |
| Storage | Outbox + `deleteObject` personal; best-effort legacy conservado |
| Redis | Denylist + force_disconnect pub/sub |
| Stripe | Cancelación real **bloqueada** (`BLOCKED_AWAITING_POLICY`); solo local + outbox |
| Medallas / misiones / gamificación | Wipe de progreso del titular; medallas de clientes BAR intactas |
| Nested `backend/backend` | Intacta salvo catálogo ya resguardado en WIP |

---

## Pruebas

```
prisma validate → OK
prisma generate → OK
nest build → OK
```

Unitarias eliminación (pattern account-deletion / bar / access-revocation / storage-deletion / storage-key / subscription-cancellation / jwt.strategy.spec):

- **60 PASS**, **1 skipped** (`account-deletion.integration` sin `ACCOUNT_DELETION_IT=1`)
- Feed WIP: magazine-feed.where + venue-events-feed specs **2 PASS**

Suite IT PostgreSQL: **preparada**, no ejecutada (sin DB efímera autorizada / sin prod).

---

## Commits en `integration/account-deletion` (desde f0ef74e)

1. `9892217` fix(feed): magazine Legend filter + venue-event end window  
2. `65856b9` chore(prisma): unpublish magazine demo seeds  
3. `476a806` chore(catalog): nested catalog + place-review audit  
4. `c46033c` feat(prisma): hard-delete outbox migrations on B2  
5. `70780e1` feat(account-deletion): USER/BAR hard-delete + outbox workers  
6. `01cd0ca` feat(auth): wire JWT/chat/register/admin  
7. `12acc56` test(account-deletion): unit suites adapted  
8. `2fbddf6` docs(account-deletion): Fase 2.x contracts  

Rama auxiliar espejo WIP: `backup/b2-pending-20261130`.

---

## Archivos clave tocados / añadidos

**Nuevos:** `access-revocation.*`, `bar-account-deletion.*`, `storage-deletion.*`, `storage-key.util.*`, `subscription-cancellation.*`, `subscription-provider-cancellation.port.*`, `admin-account-deletion.controller.ts`, docs `ACCOUNT_DELETION_*`, migraciones `20261130*`.

**Modificados:** `prisma/schema.prisma`, `account-deletion.service.ts` (+spec), `users.{module,service,controller}`, `auth.service`, `jwt.strategy`, `chat.service`, `chat.gateway`, `uploads.module`, `storage.service`, `subscriptions.module`, `admin.{module,service}`, `account-deletion.web-prep.ts`.

**No modificados:** `main`, B1, Android, web, Render, `backend/backend` src (salvo catálogo WIP previo).

---

## Riesgos pendientes

1. **SHA desplegado en Render** aún sin confirmar desde Dashboard → no autorizar deploy.  
2. Migraciones `20261130*` **no aplicadas** a ningún entorno; validar en DB efímera antes de prod.  
3. Contador histórico 73 vs 61 actuales: suites equivalentes portadas; ampliar cobertura si se desea paridad numérica exacta.  
4. Cancelación Stripe real sigue bloqueada por política (`STRIPE_CANCEL_ENABLED` / puerto).  
5. `UploadAsset` / propuestas de medalla con `onDelete: Restrict` pueden impedir borrado de cuentas admin (ruta ya rechazada).  
6. Cambio semántico chat: B2 Fase 1 borraba DIRECT; ahora se anonimiza (contrato Fase 2.1).  
7. Dumps en `backups/` locales sin versionar.  
8. Fase 4 (web/Android/deploy) **no iniciada**.

---

## Confirmación de restricciones

- Workspace: `Documents\vesper` — autorizado.  
- Sin `move_agent_to_root`, sin push, sin reset/clean, sin modificar main/B1/Android/web.  
- Sin migraciones prod, sin deploy, sin cancelar Stripe real, sin borrar cuentas reales.  
- Nested `backend/backend` conservada.  
- Detención al cierre de consolidación (este informe).
