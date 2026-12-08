# FASE 6.3.7C.1 / 6.3.7C.1.1 — Privacidad de perfiles y bloqueo de usuarios (`SEC-7A-03`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7C.1` implementación + `6.3.7C.1.1` cierre local  
**Hallazgo:** `SEC-7A-03` (exclusivo)  
**Backend oficial:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**Commit padre:** `3c60428b57ae5a3e9d2febc667b1298517d073ab`  
**Cliente móvil de referencia (solo lectura):** Android `2.0.6` (`versionCode 16`)  
**Estado:** **CERRADO Y COMITEADO LOCALMENTE** — sin merge, push ni deploy.

---

## 1. Respaldo Previo Verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7c1-backend-20261207-181933\` |
| Árbol | `791` archivos (`backend-tree`) |
| Bundle | `backend-all-refs.bundle` — `git bundle verify` OK |
| SHA-256 bundle | `98C80B9144CE7B1B87DEAD8B3BA41DB4746A4EF63A0D7EEC465348133F6E4E7B` |
| HEAD empaquetado | `3c60428b57ae5a3e9d2febc667b1298517d073ab` |

---

## 2. Revisión final (`6.3.7C.1.1`)

| # | Punto | Veredicto |
|---|-------|-----------|
| 1 | Proyección pública por allowlist explícita (`toPublicProfileView`) | **CONFIRMADO.** Sin spread de `PROFILE_SELECT` hacia el cliente ajeno. |
| 2 | Ausencia de `email`, `emailVerified`, `coins`, rachas en perfiles ajenos | **CONFIRMADO.** Tests de allowlist + SENSITIVE. |
| 3 | Perfil propio completo | **CONFIRMADO.** `getProfile(self)`, `getOwnProfileWithProgress`, `GET /auth/me`. |
| 4 | Bloqueo bilateral prevalece sobre amistad y PUBLIC | **CONFIRMADO.** Chequeo `areBlocked` antes de amistad/visibilidad; test dedicado. |
| 5 | UUID bloqueado → 404 uniforme (ambos sentidos) | **CONFIRMADO.** `getProfile` / `getSocialProfile`. |
| 6 | Búsqueda excluye bloqueados antes de paginar | **CONFIRMADO.** Bloqueos → `id: { notIn }` → `take` (sin conteos públicos). |
| 7 | Stub privado sin fugas por respuesta parcial | **CONFIRMADO.** Keys exactas stub; sin campos sensibles. |
| 8 | ADMIN sin elevación vía `GET /users/:id` | **CONFIRMADO.** Misma proyección pública; email solo en rutas admin (`AdminService.listUsers`, owner de barras). |
| 9 | Cuentas eliminadas (`deletedAt`) fuera de search/perfil | **CONFIRMADO.** `deletedAt: null` en queries + test. |
| 10 | Compatibilidad Android 2.0.6 | **CONFIRMADO.** `UserProfileDto` nullable; `SocialUserProfileDto` sin PII. |

### Rutas alternativas / residuales (fuera de alcance C.1)

| Superficie | Estado |
|------------|--------|
| `GET /users/:id`, `/users/social/:id`, `/friends/profile/:userId`, `/users/search` | Cubiertas |
| `GET /users/me`, gamificación propia | Intactas |
| Admin listUsers / owner email | Intactas (autorizadas) |
| Chat / feed / presencia WS | **No modificados.** Residual: broadcast `presence` global y posibles embeds anidados (`SEC-7A-10` / nesting social) → pendientes `6.3.7E/F` |

---

## 3. Matriz de visibilidad (definitiva)

| Contexto | Resultado |
|----------|-----------|
| Propio | Completa: email, emailVerified, coins, rachas, XP/nivel, progreso, extras sociales |
| Público ajeno (no bloqueado) | Allowlist: id, displayName, bio, avatar, visibility, isOnline, totalXp, level, createdAt, progreso/stats sociales |
| Privado sin amistad | Stub `{ id, displayName, profileVisibility: 'PRIVATE' }` (+ `isPrivate` en social) |
| Amigo | Misma allowlist pública (sin PII/economía/rachas) |
| Bloqueo A↔B | 404 `Usuario no encontrado`; excluido de search |
| ADMIN en ruta usuario | Sin email ajeno; PII solo por APIs admin con roles |

Campos sensibles omitidos en ajenos: `email`, `emailVerified`, `coins`, `loginStreakDays`, `lastLoginEpochDay`, `streakBonusTierClaimed`, `dailyChestClaimedDay`.

---

## 4. Archivos del commit

1. `src/modules/users/users.service.ts`
2. `src/modules/users/users-profile-privacy.spec.ts` *(nuevo)*
3. `docs/FASE6_3_7C1_USER_PROFILE_PRIVACY_FIX.md` *(este acta)*

**Migraciones:** ninguna.

---

## 5. Resultados de pruebas (`6.3.7C.1.1`)

| Suite | Resultado |
|-------|-----------|
| Focal privacidad (`users-profile-privacy`) | **16/16 PASS** |
| Privacidad + friends/gamification/auth-profile + B.5.1 | **71/71 PASS** |
| B.5.1 aislada (`auth-email-logout-security` + `access-revocation`) | **38/38 PASS** |
| Regresión seguridad amplia | **320/320 PASS** |
| Suite completa | **702 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript (`tsc --noEmit`) | **PASS** |

(El PASS total sube vs baseline 686 por los 16 tests nuevos de privacidad; 13 FAIL de bar-missions fuera de alcance.)

---

## 6. Limitaciones

1. Chat, feed y presencia WS no aplican `UserBlock` / `profileVisibility` en emisiones anidadas o broadcast.
2. `GET /users/:id` con JWT ADMIN no eleva a email; moderación usa rutas admin.
3. `search` no expone conteos totales; exclusión de bloqueados ocurre en el `WHERE` antes del `take`.
4. Campos extra (`questProgress`) pueden viajar en respuestas sociales; Gson Android los ignora si no están en el DTO.
5. Sin smoke contra PostgreSQL/Redis reales ni backend local (restricción de fase).

---

## 7. Pruebas físicas pendientes (`6.3.7E` / `6.3.7F`)

1. Smoke HTTP: `GET /users/:id` ajeno PUBLIC sin `email`/`coins`; propio con email.
2. Bloqueo bilateral real en PG: 404 simétrico por UUID; search sin peer bloqueado.
3. Stub PRIVATE vs amigo (proyección social) en entorno staging.
4. ADMIN: `listUsers` con email vs `GET /users/:id` sin elevación.
5. Soft-delete: usuario con `deletedAt` ausente de search y perfil.
6. Android 2.0.6: abrir perfil ajeno / social / búsqueda tras bloqueo (sin crash por nullables).
7. Residual chat/feed/presencia: inventario de fugas anidadas para fase dedicada.

---

## 8. Estado Git

- Mensaje: `fix(security): enforce user profile privacy and bilateral blocking`
- Padre: `3c60428` (`SEC-7A-08` / logout individual)
- Commits previos de hardening preservados (`e7aa3d0`, `f86eabb`, `31fc182`, `ec62849`, …)
- Sin merge / push / deploy
