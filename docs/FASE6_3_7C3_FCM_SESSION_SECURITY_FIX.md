# FASE 6.3.7C.3 — Seguridad y revocación FCM (`SEC-7A-09` componente FCM)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7C.3` — Implementación compatible y pruebas aisladas  
**Hallazgo:** `SEC-7A-09` — **solo componente FCM** (purga R2 explícitamente fuera de alcance)  
**Backend oficial:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline (sin commit de esta fase):** `bb1acb9c4ef887902e371bcd546adda46c47d1df`  
**Cliente móvil de referencia (solo lectura):** Android `2.0.6` (`versionCode 16`)  
**Estado:** **PARCIAL (C.3)** → binding completo en C.3.2; **cierre y commit local en C.3.3**. Sin merge/push/deploy.

---

## 1. Respaldo Previo Verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7c3-backend-20261207-184518\` |
| Árbol | `796` archivos |
| Bundle | `git bundle verify` OK |
| SHA-256 | `3994A6F5CB3DE222B783139D9C737EED711A8C9681684AF55E52BBD88B018002` |
| HEAD empaquetado | `bb1acb9c4ef887902e371bcd546adda46c47d1df` |

---

## 2. Modelo de vinculación FCM

### 2.1 Esquema actual (`DeviceToken`)

| Campo | Rol |
|-------|-----|
| `id` | PK |
| `userId` | Dueño de la fila (cascade on user delete) |
| `token` | Token FCM **único** global |
| `platform` | `android` / `ios` |
| `createdAt` / `updatedAt` | Auditoría |

**No existe** `familyId`, `sessionId`, `deviceId` ni vínculo con `RefreshToken`.

```
Usuario 1──* DeviceToken (por token FCM)
Sesión (fid) ⟂ DeviceToken   ← sin arista en BD
```

### 2.2 Flujos Android 2.0.6 (solo lectura)

| Evento | Cliente |
|--------|---------|
| Login / sync post-auth | `FcmTokenRegistrar.registerNow()` → `POST` register |
| Logout individual | `api.logout(refresh)` luego `unregisterNow()` (token local) |
| Logout-all | `api.logoutAll()` luego `unregisterNow()` |
| Revocación remota | `clearLocalStateOnly()` — **sin** POST autenticado (evita deadlock 6.3.6E.8) |
| Cambio de cuenta mismo dispositivo | Nuevo JWT + `registerDeviceToken` → reasigna `userId` del token único |

### 2.3 ¿Revocación FCM individual garantizable sin migración/Android?

**No.** Sin columna de sesión en `DeviceToken` y sin `fcmToken` en `LogoutDto` (Android 2.0.6 solo envía `refreshToken`), el servidor **no puede** saber qué fila FCM pertenece al `fid` que se cierra.

| Enfoque | Requiere | Decisión C.3 |
|---------|----------|----------------|
| Añadir `familyId` a `DeviceToken` | Migración + registro Android con fid | **No** (sin autorización de migración / sin cambiar Android) |
| `fcmToken?` opcional en logout | Cambio de contrato (+ idealmente Android) | **No** en C.3 — documentado para `6.3.7D` / E |
| Confiar en `unregister` Android + purga global en eventos de seguridad | Compatible 2.0.6 | **Adoptado** |

**Logout individual en servidor:** revoca solo la familia refresh; **no** llama `deviceToken.deleteMany`. La limpieza FCM de ese dispositivo es **best-effort** vía `unregisterDeviceToken` del cliente. Otras sesiones conservan sus tokens.

---

## 3. Corrección aplicada (sin migraciones)

| Superficie | Comportamiento |
|------------|----------------|
| `logoutAll` / `bumpSecurityAndRevokeAll` | `deviceToken.deleteMany({ userId })` **dentro** de la misma TX que `securityVersion` + refresh revoke |
| `changePassword` | Purga FCM en la TX de rotación de credenciales |
| `resetPassword` | Idem |
| `setUserRole` (admin) | Purga FCM en la TX al cambiar rol (sesiones revocadas) |
| Eliminación USER/BAR | Ya purgaba `deviceToken` (intacta) |
| `registerDeviceToken` | TX; reasignación de token único a nuevo `userId` (cambio de cuenta) |
| `unregisterDeviceToken` | Solo `{ userId, token }` del caller |
| `FcmService.sendToUser` | Solo filas del `userId` destino; stale tokens borrados por código FCM; **no** loguea tokens completos |
| Logout individual servidor | Sin borrado masivo FCM (preserva otros dispositivos) |

### Pendientes / enviadas / revocadas

- **Revocada (filas BD):** deja de ser seleccionada por `sendToUser` → no hay envíos nuevos.
- **Ya entregada al dispositivo:** FCM no permite retractar notificaciones ya mostradas — **no se afirma lo contrario**.
- **Pendiente en cola FCM:** fuera de control de la app tras `sendEachForMulticast` exitoso.

---

## 4. Archivos modificados (sin commit)

1. `src/modules/auth/auth.service.ts`
2. `src/modules/admin/admin.service.ts`
3. `src/modules/notifications/notifications.service.ts`
4. `src/modules/admin/admin-role-security.mock.ts`
5. `src/modules/notifications/fcm-session-security.spec.ts` *(nuevo)*
6. `docs/FASE6_3_7C3_FCM_SESSION_SECURITY_FIX.md` *(este acta)*

**Migraciones:** ninguna. **Android / web / R2 / bar-missions:** no tocados.

---

## 5. Resultados de pruebas

| Suite | Resultado |
|-------|-----------|
| Focal FCM (`fcm-session-security`) | **9/9 PASS** |
| Focal + auth/admin/health/privacidad | **127/127 PASS** |
| Regresión seguridad amplia | **345/345 PASS** |
| Suite completa | **727 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript | **PASS** |

---

## 6. Compatibilidad Android 2.0.6

- Register / unregister sin cambio de DTO.
- Logout body sigue siendo `{ refreshToken }`.
- Tras `changePassword` el cliente recibe tokens nuevos y puede re-registrar FCM en el siguiente sync.
- `clearLocalStateOnly` en revocación remota **no** se altera (no reintroducir deadlock 6.3.6E.8).

---

## 7. Limitaciones

1. **Logout individual servidor** no garantiza borrado FCM de ese dispositivo si el cliente no completa `unregister` (red/kill). Residual hasta stale-token FCM o próximo logout-all/password.
2. Sin `familyId` en `DeviceToken`, imposible acotar FCM por sesión en backend.
3. Mensajes FCM ya entregados no se retiran.
4. Componente R2 de `SEC-7A-09` **no** tratado en C.3.
5. Sin Firebase/PG/Redis reales en esta fase.

### Alternativas futuras (no implementadas)

1. Migración: `DeviceToken.familyId` + registro con `fid` del access/refresh.
2. `LogoutDto.fcmToken?: string` opcional + Android 2.0.7+ enviándolo en logout.
3. Denylist Redis de tokens FCM por TTL corto tras logout individual (complejidad / sin vínculo fiable).

---

## 8. Pruebas físicas multi-dispositivo (`6.3.7E` / `F`)

1. Dos dispositivos A/B: logout en A → B sigue recibiendo push; A deja de recibir tras unregister.
2. Logout-all → ninguno recibe hasta nuevo login + register.
3. changePassword / resetPassword → pushes previos cortados; re-registro post-login.
4. Cambio de rol admin → FCM purgado; re-login registra de nuevo.
5. Mismo dispositivo: logout cuenta 1, login cuenta 2 → pushes van a cuenta 2.
6. Matar app durante logout A → documentar residual hasta stale cleanup.
7. Confirmar que revocación remota usa `clearLocalStateOnly` (sin deadlock).

---

## 9. Estado Git

- Rama: `feature/backend-security-hardening`
- Binding completo: C.3.2; cierre + commit local: **C.3.3**
- Acta cierre: `docs/FASE6_3_7C3_3_FCM_SESSION_SECURITY_CLOSE.md`
- **No** merge / push / deploy / migrate deploy
