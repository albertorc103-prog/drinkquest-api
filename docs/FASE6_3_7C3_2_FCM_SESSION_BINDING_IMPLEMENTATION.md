# FASE 6.3.7C.3.2 — Implementación vinculación FCM por sesión

**Fecha:** 2026-12-07  
**Fase:** `6.3.7C.3.2` — Implementación + pruebas aisladas  
**Hallazgo:** `SEC-7A-09` componente FCM (completo respecto a binding por sesión)  
**Diseño:** `docs/FASE6_3_7C3_1_FCM_SESSION_BINDING_DESIGN.md`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `bb1acb9c4ef887902e371bcd546adda46c47d1df`  
**Android:** `2.0.6` — sin cambios (fid desde access JWT)  
**Estado:** **SUPERSEDED por C.3.3** — cierre y commit local en `docs/FASE6_3_7C3_3_FCM_SESSION_SECURITY_CLOSE.md`.

---

## 1. Respaldo Previo

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7c3-2-backend-20261207-190015\` |
| Bundle SHA-256 | `716D9EED939BC7E16CFF13289530BC289D9133FEA7294426881886209B2770DD` |
| Árbol | `799` archivos (incluye cambios C.3 sin commit) |
| Extra | `WORKING_TREE_STATUS.txt`, `WORKING_TREE.diff` |
| HEAD empaquetado | `bb1acb9` |

---

## 2. Migración exacta (no ejecutada)

**Carpeta:** `prisma/migrations/20261207200000_device_token_session_family/migration.sql`

```sql
ALTER TABLE "device_tokens" ADD COLUMN IF NOT EXISTS "family_id" UUID;

CREATE INDEX IF NOT EXISTS "device_tokens_family_id_idx" ON "device_tokens"("family_id");

CREATE INDEX IF NOT EXISTS "device_tokens_user_id_family_id_idx" ON "device_tokens"("user_id", "family_id");
```

| Propiedad | Cumplimiento |
|-----------|--------------|
| Aditiva | Sí — solo columna nullable + índices |
| Sin DELETE de filas | Sí |
| Sin backfill / asociaciones inventadas | Sí — legacy queda `NULL` |
| Sin FK a refresh individuales | Sí — ancla = UUID de familia |
| Compatible con backend anterior | Lectura: columna ignorada hasta deploy de código nuevo |

### Rollback / despliegue gradual

1. **Deploy migración** (nullable) antes o junto al código que escribe `familyId`.  
2. **Código:** register exige `fid`; send ignora `NULL`; logout borra por familia.  
3. **Rollback app:** revertir release Nest; columna puede permanecer.  
4. **Rollback esquema** (tras código sin `familyId`):  
   `DROP INDEX …; ALTER TABLE device_tokens DROP COLUMN family_id;`  
5. Dispositivos legacy dejan de recibir push privado hasta re-login + `registerDeviceToken`.

**No** se ejecutó `migrate deploy` / `db push` ni conexión a PG real en esta fase.

---

## 3. Comportamiento implementado

| Flujo | Comportamiento |
|-------|----------------|
| `POST /notifications/device-tokens` | `familyId` desde `user.fid` (JWT). Sin fid → **400**. Familia sin refresh activo → **401**. Upsert `userId`+`familyId` bajo advisory lock. |
| Logout individual | En la misma TX: revoca refresh de la familia **y** `deviceToken.deleteMany({ userId, familyId })`. |
| LogoutAll / password / rol | Purge por `userId` (C.3, intacto). |
| Refresh rotation | Misma `familyId` → FCM sigue válido sin re-bind obligatorio. |
| `FcmService.send*` | Solo filas con `familyId NOT NULL` **y** refresh activo `(userId, familyId)`. Legacy `NULL` **no** recibe privado. Fallo PG → **no envía**. |
| Stale FCM | `deleteMany({ id: { in: staleIds } })` — no borra por solo token (protege reasignación concurrente). |
| Android 2.0.6 | Body sin cambios; `clearLocalStateOnly` no tocado (E.8). |

### Mensajes

| Estado | Tratamiento |
|--------|-------------|
| Ya entregados | No retractables |
| En vuelo FCM | Tras `sendEachForMulticast` OK, fuera de control app |
| Futuros / pendientes de envío | Solo familias activas vinculadas |

---

## 4. Archivos

1. `prisma/schema.prisma`  
2. `prisma/migrations/20261207200000_device_token_session_family/migration.sql`  
3. `src/modules/notifications/notifications.service.ts`  
4. `src/modules/notifications/notifications.controller.ts`  
5. `src/modules/notifications/fcm.service.ts`  
6. `src/modules/auth/auth.service.ts` (logout por familia)  
7. `src/modules/admin/admin.service.ts` / `admin-role-security.mock.ts` (C.3)  
8. `src/modules/notifications/fcm-session-security.spec.ts`  
9. `docs/FASE6_3_7C3_FCM_SESSION_SECURITY_FIX.md` (C.3)  
10. `docs/FASE6_3_7C3_1_FCM_SESSION_BINDING_DESIGN.md`  
11. `docs/FASE6_3_7C3_2_FCM_SESSION_BINDING_IMPLEMENTATION.md` *(este)*  

---

## 5. Resultados

| Suite | Resultado |
|-------|-----------|
| `prisma validate` | **OK** |
| `prisma generate` (sin DB) | **OK** |
| Focal FCM (C.3.2) | **12/12 PASS** |
| Focal seguridad ampliada (C.3.2) | **130/130 PASS** |
| Regresión seguridad (C.3.2) | **348/348 PASS** |
| Suite completa (C.3.2) | **730 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript | **PASS** |
| Cierre C.3.3 | Focal FCM **15/15**; regresión **351/351**; suite **733 PASS** / 13 FAIL / 11 omitidas — ver acta C.3.3 |

---

## 6. Compatibilidad Android 2.0.6

- Register/unregister DTO sin cambios.  
- Access post-SEC-7A-19 incluye `fid` → register vincula.  
- Access legacy sin `fid` → 400 en register (usuario debe refrescar/re-login).  
- Tras migrate+deploy: primer sync/`registerNow` recupera push.

---

## 7. Limitaciones

1. Migración **no aplicada** a ningún entorno en esta fase.  
2. Hasta re-registro, legacy `family_id NULL` no recibe push privado (intencional).  
3. Pushes ya entregados no se retiran.  
4. Componente R2 de `SEC-7A-09` sigue fuera de alcance.  
5. Sin Firebase/PG/Redis reales.

---

## 8. Pendientes físicos (`6.3.7E` / `F`)

1. `migrate deploy` staging + verificar columna/índices.  
2. Dos dispositivos: logout A corta solo A.  
3. Legacy pre-migrate: silencio hasta re-register.  
4. Access sin fid (si aún existe) → 400 en register.  
5. Password / logout-all → cero push hasta nuevo register.  
6. Confirmar cero deadlock E.8 en revocación remota.

---

## 9. Estado Git

- Baseline: `bb1acb9`  
- Cierre y commit local: fase `6.3.7C.3.3` (`FASE6_3_7C3_3_FCM_SESSION_SECURITY_CLOSE.md`)  
- **No** merge / push / deploy / migrate deploy
