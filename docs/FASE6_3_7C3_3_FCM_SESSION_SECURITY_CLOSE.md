# FASE 6.3.7C.3.3 — Cierre local de seguridad FCM (`SEC-7A-09`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7C.3.3` — Revisión final + cobertura + commit local  
**Hallazgo:** `SEC-7A-09` componente FCM (binding por familia de sesión)  
**Precedente:** C.3 / C.3.1 / C.3.2  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `bb1acb9c4ef887902e371bcd546adda46c47d1df`  
**Android:** `2.0.6` — **solo lectura** (sin cambios)  
**Estado:** **CERRADO Y COMITEADO LOCALMENTE** — sin migrate deploy, merge, push ni deploy.

---

## 1. Checklist adversarial FCM (confirmado)

| Requisito | Evidencia |
|-----------|-----------|
| Registro vinculado a usuario + familia activa | `registerDeviceToken` exige `familyId` (JWT `fid`); refresh activo o 401 |
| Logout individual elimina solo su familia | `auth.logout` → `deviceToken.deleteMany({ userId, familyId })` en misma TX |
| LogoutAll / password / reset / rol = purga global | Intacta desde C.3 (`userId`) |
| Eliminación USER/BAR limpia FCM | `account-deletion` / `bar-account-deletion` `deleteMany({ userId })` |
| Rotación refresh mantiene asociación | Misma `familyId`; send valida familia activa |
| Familia revocada/expirada sin push privado | Filtro `revokedAt: null` + `expiresAt > now`; tests |
| Legacy `family_id NULL` sin contenido privado | `familyId: { not: null }` + filtro |
| Reasignación segura entre cuentas/sesiones | Upsert por token UNIQUE → `userId`+`familyId` nuevos |
| Logout/cleanup tardío no borra reasignados | `unregister` por `{ userId, token }`; stale por `id` |
| Registro concurrente vs revocación | Familia revocada → 401; otras familias intactas |
| Emisores privados respetan validación | Solo `FcmService.sendToUser` / `sendToUsers` |
| PG indisponible impide envíos privados | `loadActiveBoundTokens` fail-closed → `[]` |

### Android 2.0.6 (lectura)

| Punto | Hallazgo |
|-------|----------|
| JWT legacy sin `fid` → 400 | Backend; cliente solo registra si `isLoggedIn` |
| Sin bucles de registro | Fallo → log; no reintento agresivo en `registerNow` |
| Registro tras nuevo login | `PostAuthSyncScheduler` → `scheduleRegister()` |
| Recuperación tras refresh | Rotación conserva `fid`; sin re-bind obligatorio |
| Sin regresión deadlock E.8 | `SessionTokenRefresher` → `clearLocalStateOnly()` intacto |

### Mensajes en vuelo / ya aceptados por Firebase

- **Ya entregados al dispositivo:** no retractables.
- **Aceptados por FCM tras `sendEachForMulticast` OK:** fuera de control de la app.
- **Pendientes de selección en backend:** solo familias activas vinculadas; legacy/revocadas no se envían.

---

## 2. Migración (no ejecutada)

**Carpeta:** `prisma/migrations/20261207200000_device_token_session_family/migration.sql`

```sql
ALTER TABLE "device_tokens" ADD COLUMN IF NOT EXISTS "family_id" UUID;

CREATE INDEX IF NOT EXISTS "device_tokens_family_id_idx" ON "device_tokens"("family_id");

CREATE INDEX IF NOT EXISTS "device_tokens_user_id_family_id_idx" ON "device_tokens"("user_id", "family_id");
```

| Propiedad | Cumplimiento |
|-----------|--------------|
| `family_id` nullable | Sí |
| Índices correctos / no redundantes | `(family_id)` + `(user_id, family_id)` — propósitos distintos (purge por familia vs consultas user+familia) |
| Sin backfill artificial | Sí |
| Sin DROP / DELETE / cambios ajenos | Sí |
| Compatible con filas existentes | Legacy queda `NULL` |
| Compatible estructuralmente con backend anterior | Columna ignorada hasta código nuevo |
| Orden de aplicación | Migración aditiva antes/junto al código que escribe `familyId` |

**Rollback de aplicación sin eliminar columna:** revertir release Nest; la columna puede permanecer.  
**Advertencia:** volver al backend anterior **puede reintroducir** envío privado a registros legacy (`family_id NULL`) si el código viejo no filtra por familia.

**No** se ejecutó `migrate deploy` / `migrate dev` / `db push`.

---

## 3. Cobertura añadida en C.3.3

1. Unregister tardío de cuenta previa no borra token reasignado.  
2. Familia expirada: no registra ni recibe push.  
3. Registro concurrente tras revocar familia A no revive A; B permanece.

---

## 4. Resultados de prueba (C.3.3)

| Suite | Resultado |
|-------|-----------|
| Focal FCM (`fcm-session-security`) | **15/15 PASS** |
| Focal seguridad (8 suites) | **133/133 PASS** |
| Regresión seguridad amplia | **351/351 PASS** |
| Suite completa | **733 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| `prisma validate` | **OK** |
| `prisma generate` (sin DB) | **OK** |
| TypeScript (`tsc --noEmit`) | **PASS** |

---

## 5. Pendientes físicos (`6.3.7E` / `F`)

1. `migrate deploy` en staging + verificar columna/índices.  
2. Dos dispositivos reales: logout A corta solo push de A.  
3. Legacy pre-migrate: silencio privado hasta re-register.  
4. Access sin `fid` (si existe) → 400 en register.  
5. Password / logout-all → cero push hasta nuevo register.  
6. Confirmar cero deadlock E.8 en revocación remota con build 2.0.6.  
7. Observar cola FCM en vuelo tras logout inmediato (límite de plataforma).

---

## 6. Commit local autorizado

- Mensaje: `fix(security): bind FCM device tokens to authenticated session families`
- Hash: el de `git rev-parse HEAD` tras este commit en `feature/backend-security-hardening`
- Alcance: exclusivo componente FCM `SEC-7A-09` (código + migración versionada + actas).
- Auditoría: sin secretos en el diff; índices documentados arriba.
- **Sin** merge / push / deploy / migrate deploy.
