# FASE 6.3.7C.5 / C.5.1 — Seguridad CORS, JWT y presencia (`SEC-7A-10`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7C.5.1` — Revisión final + pruebas + commit local  
**Hallazgo:** `SEC-7A-10` (+ corrección parcial `SEC-7A-14` CORS)  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `40325aedcc8ca4d12c690f36dce0722d288031a9`  
**Android:** `2.0.6` / `16` — sin cambios de contrato  
**Estado:** **CERRADO EN LOCAL** — commit exclusivo `SEC-7A-10`; sin migrate / merge / push / deploy.

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7c5-backend-20261207-194514\` |
| Bundle SHA-256 | `81D84B396C9913FC50221723355C68479802AEDDA72890F830EE633000401F6E` |
| HEAD | `40325ae` |
| Extra | `R2_TOCTOU_PREDEPLOY.txt` — TOCTOU residual PG↔R2 (C.4.1) registrado como requisito de revisión previa al despliegue |

Migración FCM `20261207200000_device_token_session_family` **preservada / no ejecutada**.

---

## 2. Revisión final CORS (HTTP + WebSocket)

| Control | Resultado |
|---------|-----------|
| Localhost / loopback / `10.0.2.2` / `.localhost` / `.local` en production | **Rechazados** aunque figuren en `CORS_ORIGINS` o `APP_PUBLIC_URL` (`stripDevelopmentOrigins` + barrera runtime) |
| Allowlist | Coincidencia **exacta** (`Set.has`); sin prefijos ni comodines parciales |
| Wildcard `*` con credentials | **Fail-closed** en production |
| `https://drinkquest.app` / `https://www.drinkquest.app` | Preservados en merge por defecto |
| Sin `Origin` (Android / curl) | **Permitido** |
| Socket.IO | Misma política vía `buildSocketIoCorsOptions` / `ConfigurableIoAdapter` |
| Rechazo CORS | `callback(null, false)` — **sin** `Error` → mitiga HTTP 500 / cabeceras indebidas (**parcial `SEC-7A-14`**) |

Trust proxy y rate limiting global: **no modificados**.

### Matriz de orígenes

| Origen | Production | Development (lista) | Development (vacío/`*`) |
|--------|------------|---------------------|-------------------------|
| `https://drinkquest.app` / `www` | Permitido | Permitido si en merge | `origin: true` |
| `https://api.drinkquest.app` / Render API | Permitido | Idem | Idem |
| `CORS_ORIGINS` env | Permitidos (salvo dev strip) | Permitidos | N/A si allow-all |
| Localhost / loopback / emulador | **Rechazado** | Permitido | Permitido |
| Origen desconocido | `callback(null, false)` | Idem | N/A |
| Sin `Origin` | Permitido | Permitido | Permitido |

---

## 3. Revisión final JWT (fail-closed)

| Control | Resultado |
|---------|-----------|
| Arranque production | `resolveAuthSecrets` **fail-closed** antes de aceptar tráfico |
| Access ≠ refresh | Obligatorio en production |
| Longitud | ≥ 32 caracteres |
| Fallbacks `dev_*` / valores débiles (`changeme`, `secret`, …) | **Rechazados** en production |
| Exposición en logs/excepciones | Solo nombres de variable / motivo; **nunca** el valor del secreto |

### Validación futura de variables en Render (sin imprimir valores)

Checklist operativo pre-deploy / post-rotate (ejecutar en panel o shell de Render; **no** volcar secretos a logs, tickets ni actas):

1. Confirmar que existen `JWT_ACCESS_SECRET` y `JWT_REFRESH_SECRET` (o `JWT_SECRET` + refresh distinto).
2. Verificar longitud ≥ 32 y desigualdad access≠refresh con comparación booleana local (`len`, `a != b`), **sin** `echo`/`print` del valor.
3. Confirmar `NODE_ENV=production` y que el proceso no arranca si faltan secretos (smoke de boot controlado).
4. No pegar secretos en chat, PRs ni dumps de `env`.

Desarrollo: fallbacks `dev_*` solo fuera de production.

---

## 4. Revisión final presencia

| Regla | Confirmación |
|-------|--------------|
| Sin broadcast global | Eliminado `server.emit('presence', …)`; tests afirman `serverBroadcasts` vacío |
| Destinatarios | `FriendsService.listPresenceRecipientIds` = amigos − bloqueo bilateral |
| Preferencias de privacidad | `profileVisibility` + gating `includePresence` solo amigos; search fuerza `isOnline: false` |
| Bloqueo bilateral | Prevalece en recipients y en `listFriends` |
| Consultas alternativas | Search / perfil desconocido no revelan presencia real |
| Usuarios eliminados | Account deletion borra friendships/blocks; no quedan peers huérfanos |
| Multi-sesión | Online mientras quede socket/`scard>0`; offline solo al cerrar la última |
| Desconexión tardía | Fail-closed Redis: no marca offline ni emite offline si `scard` falla / sesión nueva gana carrera |
| Fallos Redis/PG | No broadcast; no fuerza offline privado incorrecto |
| Android 2.0.6 | Evento `presence` `{ userId, online }`; auth Bearer / `auth.token` |
| Revocación | `securityVersion` / `fid` vía handshake + `emitToUser` / eviction preservados |

---

## 5. Corrección parcial `SEC-7A-14` (CORS)

- **Cubierto aquí:** rechazo CORS con `callback(null, false)` en lugar de `callback(new Error(...))`, evitando HTTP 500 y cabeceras de autorización indebidas en origen no allowlisted.
- **Pendiente fuera de C.5:** `@SkipThrottle()` en `FeedController` (resto de `SEC-7A-14`) → `6.3.7D` / auditoría.

---

## 6. Archivos del commit `SEC-7A-10`

1. `src/common/utils/cors.util.ts`  
2. `src/common/utils/cors.util.spec.ts`  
3. `src/config/auth.config.ts`  
4. `src/config/auth.config.spec.ts` *(nuevo)*  
5. `src/modules/friends/friends.service.ts`  
6. `src/modules/friends/friends.service.spec.ts`  
7. `src/modules/users/users.service.ts`  
8. `src/modules/users/users-profile-privacy.spec.ts`  
9. `src/sockets/chat.gateway.ts`  
10. `src/sockets/chat-gateway-security.spec.ts`  
11. `docs/FASE6_3_7C5_CORS_JWT_PRESENCE_SECURITY_FIX.md`

---

## 7. Resultados de prueba (C.5.1)

| Suite | Resultado |
|-------|-----------|
| Focal CORS/JWT/friends/WS/privacy | **64/64 PASS** |
| Regresión seguridad amplia | **423 PASS**, 11 omitidas |
| Suite completa | **759 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| TypeScript (`tsc --noEmit -p tsconfig.build.json`) | **PASS** |
| Prisma validate | **OK** |

---

## 8. Compatibilidad

- Android 2.0.6: sin Origin en HTTP; WS Bearer/`auth.token`; shape `presence` intacto.  
- Web drinkquest.app / www: allowlist exacta.  
- Dev local: localhost / emulador solo fuera de production.

---

## 9. Pendientes reales `6.3.7E` / `F`

1. Preflight CORS real en staging (permitido vs evil; sin 500).  
2. Boot Render fail-closed con secretos ausentes/iguales/cortos (sin imprimir valores).  
3. Dos clientes amigos vs desconocido: presence solo al amigo.  
4. Bloqueo bilateral corta presence en tiempo real.  
5. Multi-pestaña / multi-réplica: offline solo al cerrar la última sesión válida.  
6. Resto `SEC-7A-14`: rate-limit `FeedController` (`@SkipThrottle`).  
7. Revisión pre-deploy del TOCTOU residual R2 (C.4.1) — **no corregido en C.5**.  
8. Migración FCM `device_token_session_family` — **pendiente de ejecución autorizada**.

---

## 10. Estado Git

- Commit local exclusivo `SEC-7A-10` (mensaje abajo).  
- **No** merge / push / deploy / migrate / cambio de vars Render / rotación de secretos.

```
fix(security): harden production CORS JWT configuration and presence privacy
```
