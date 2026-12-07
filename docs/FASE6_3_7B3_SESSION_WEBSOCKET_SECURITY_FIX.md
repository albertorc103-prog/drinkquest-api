# FASE 6.3.7B.3 / 6.3.7B.3.1 — Seguridad de Sesiones, Revocación Distribuida y WebSocket (`SEC-7A-05`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7B.3` + `6.3.7B.3.1` — Implementación, revisión adversarial final y cierre local de `SEC-7A-05`  
**Backend oficial:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama activa:** `feature/backend-security-hardening`  
**Commit padre (`HEAD` previo):** `31fc182c3c3334239bb94e5eb7406004b87af2b4` (`ec62849401d44cb98d8e7aeac73294b46149ff7d` preservado; `main` intacta en `01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38`)  
**Cliente móvil de referencia (solo lectura, sin modificar):** Android `2.0.6` (`versionCode 16`, validado)  
**Estado:** **CERRADO Y COMITEADO LOCALMENTE EN `feature/backend-security-hardening`** — sin `merge`, `push` ni `deploy`.

---

## 1. Respaldo Previo Verificado

Antes de modificar cualquier archivo del repositorio se creó un respaldo íntegro fuera del árbol Git:

- **Directorio de respaldo:** `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7b3-backend-20261207-114537\`
- **Copia de árbol (`backend-tree\`):** `778` archivos respaldados (`src`, `prisma`, `test`, `docs`, `tools`, configuraciones).
- **Bundle Git completo (`backend-all-refs.bundle`):**
  - Verificación: `git bundle verify` → **`is okay`** (`15` refs completas incluyendo `feature/backend-security-hardening` @ `31fc182` y `main` @ `01f49e0`).
  - `SHA-256`: `2F5F6D0FBC4258F35148107868ECFDBC1F0A86FCF68CEE7C2E2303467B59202B`.
- **Manifiesto (`MANIFEST.txt`) — `SHA-256` baseline de archivos auditados:**
  - `src/sockets/chat.gateway.ts`: `C30F92827F2A7225F59663B88A6FB6A7247A8565FCC088C775D5F593F007C715`
  - `src/sockets/sockets.module.ts`: `7D50B4F2C77873E41D38E4C16D629D577A49F0AF9F047EF5E9C50725163ECAC9`
  - `src/common/realtime/realtime-hub.service.ts`: `C942B7DC025208451EE514EC9CDCC480B929C27F4BF3B2862D95553E5A8B89E82`
  - `src/common/auth/access-revocation.service.ts`: `180588E9C4A9BDCA2DDF0131F36B6EFC7C3A715516640C41364159B11442126F`
  - `src/common/auth/access-revocation.service.spec.ts`: `78370B5453BA5DA8D4B3796E2E9A0A37FC6E7CAF802F5848F3BF39FBEDE053E8`
  - `src/modules/auth/strategies/jwt.strategy.ts`: `AB3180618385E2B9D49F076E358E58A7CDDFF8C7D5C1728C1B69BE3D0B9D2B01`
  - `src/modules/auth/auth.service.ts`: `CB10B5031646A560A29237925D49D7193C8F06DF50632F08BF57190F36E9EE94`
  - `src/modules/auth/auth.module.ts`: `C998CAB8CCC667B40458AA3733BA380CECB55CFC7602DE2187B811523CF5E486`
  - `src/modules/admin/admin.service.ts`: `2F70C8F61EBDE5E5D433CB13FA273E9F787572707BDE4A9D2A00BBDC7B27AAC0`
  - `src/modules/users/users.service.ts`: `E6140CD006F0B98D8D3A7A33B05194D504C1BC7A3A1B05BAFF3D9BD3DDBD7E4A`

---

## 2. Hallazgos Resueltos (`SEC-7A-05`)

1. **`ChatGateway` (`src/sockets/chat.gateway.ts`):**
   - Autenticaba de forma asíncrona dentro de `handleConnection`, *después* de que Socket.IO ya había aceptado el handshake del namespace `/chat` y suscrito los `@SubscribeMessage`.
   - Ninguno de los 6 eventos (`join_room`, `typing`, `send_message`, `toggle_reaction`, `read_message`, `read_room`) revalidaba expiración del JWT (`exp`), denylist, cuenta activa (`deletedAt === null`) ni `securityVersion` contra PostgreSQL, ni protegía frente a sockets no autenticados, ráfagas concurrentes, entrega saliente a sockets pasivos obsoletos o expiración en inactividad.
   - Las excepciones lanzadas en eventos WS carecían de un filtro WS dedicado (`@UseFilters`).
2. **`AuthService` (`src/modules/auth/auth.service.ts`) y `AccessRevocationService` (`src/common/auth/access-revocation.service.ts`):**
   - `logoutAll`, `changePassword` y `resetPassword` solo invocaban `this.realtime.disconnectUser(userId)` en memoria local y **no** publicaban en `auth:force_disconnect` mediante `AccessRevocationService.forceDisconnect`.
   - El canal `auth:force_disconnect` y `RealtimeHub.disconnectUser` no distinguían la versión/generación de sesión (`securityVersion`), por lo que una notificación tardía o fuera de orden podía desconectar erróneamente una sesión nueva legítima (p. ej. el par recién emitido en `changePassword` o un re-login inmediato).
3. **Carrera `AuthService.refresh` vs `securityVersion` y tokens legacy sin `sv`:**
   - `AuthService.refresh` leía `stored.user.securityVersion` fuera de un bloqueo por cuenta y firmaba `refreshToken` sin claim `sv`. Si `logoutAll`, `changePassword`, `resetPassword` o `AdminService.setUserRole` ocurrían en paralelo (o durante un despliegue gradual con tokens legacy sin `sv`), podía sobrevivir o acuñarse un token válido posterior a la revocación.

---

## 3. Diseño e Implementación Consolidada

### 3.1 Autenticación Pre-Handshake antes de aceptar `/chat` (`ChatGateway`)
- `ChatGateway` implementa `OnGatewayInit`, `OnModuleInit` y `OnModuleDestroy`, registrando de forma idempotente (`WeakSet`) un middleware de namespace `server.use((client, next) => ...)`:
  - Extrae token desde `handshake.auth.token` (contrato Android `2.0.6`) o `Authorization: Bearer <token>`.
  - Verifica firma criptográfica `HS256` con `auth.accessSecret` e `ignoreExpiration: false`.
  - Rechaza tokens con `type === 'refresh'`, `sub` vacío, `sv` ausente/negativo/no entero o `exp <= now`.
  - Consulta `accessRevocation.isRevoked(userId)` (exclusivo de cuentas eliminadas; *fail-open* hacia PostgreSQL si Redis cae).
  - Consulta autoritativamente PostgreSQL vía `users.findAuthSecurity(userId)` (`deletedAt: null`, `id`, `role`, `securityVersion`), verificando `user.securityVersion === payload.sv` y rol válido (`Role`).
  - Si cualquier verificación falla (o si PostgreSQL no está disponible), invoca `next(err)` **antes** de aceptar el namespace `/chat`: Socket.IO emite `CONNECT_ERROR`, no añade el socket a `namespace.sockets`, no dispara `handleConnection` y NestJS no registra oyentes `@SubscribeMessage`.

### 3.2 Revalidación de los 6 Eventos Protegidos, Entrega Saliente Verificada y Expiración en Inactividad
- Los 6 eventos protegidos (`join_room`, `typing`, `send_message`, `toggle_reaction`, `read_message`, `read_room`) pasan obligatoriamente por `executeProtectedEvent(client, eventName, handler)`:
  1. **Rechazo inmediato de sockets no autenticados o revocados** (`WsException` + `evictRevokedSocket` idempotente, cero llamadas a `ChatService`).
  2. **Cola FIFO asíncrona por socket** (`eventTail` con tope `MAX_PENDING_EVENTS_PER_SOCKET = 32`): evita carreras entre eventos simultáneos del mismo cliente sin introducir bloqueos indefinidos.
  3. **Revalidación viva en cada evento (`revalidateSocketSession`)**: comprueba `tokenExp * 1000 > Date.now()`, `accessRevocation.isRevoked`, cuenta activa en PostgreSQL (`users.findAuthSecurity`), rol válido, `dbUser.securityVersion === state.securityVersion` y pertenencia a la sala (`assertParticipant` / validación interna en `ChatService`).
  4. **Barrera post-`await` (`assertStillActivePostAwait`)**: suprime uniones tardías a salas, difusión de `typing` y respuestas `ack` hacia un socket revocado o expirado mientras un `await` estaba en curso.
- **Protección de entrega saliente privada (`RealtimeHub.emitToUser`, `emitToRoom`, `purgeStaleSocketsInRoom`):**
  - Antes de entregar cualquier evento privado (`message`, `messenger_summary`, `notification`, `reaction_updated`) o de sala (`read`, `typing`) a sockets locales registrados, `RealtimeHub` purga síncronamente sockets desconectados, revocados o con `tokenExp <= now`, y revalida contra PostgreSQL (con coalescencia de promesas simultáneas por `userId`) que `socket.securityVersion === dbUser.securityVersion`.
  - Si un mensaje de Redis Pub/Sub se perdió o el socket permanecía pasivo/inactivo tras una revocación o expiración, el socket es expulsado en el acto (`leaveAllManagedRooms` + limpieza de presencia + `disconnect(true)`) y **no recibe el mensaje privado**.
- **Temporizador de expiración en inactividad (`scheduleSocketExpiryTimer`):**
  - Cada socket autenticado programa un `setTimeout(..., ttlMs)` con `.unref()` acotado a `MAX_NODE_TIMEOUT_MS` que ejecuta `evictRevokedSocket(client, 'token_expired_idle')` al vencer `tokenExp`, liberando salas (`user:*`, `user_sv:*`, `room:*`), presencia (`online:{userId}` / `isOnline`) y referencias en memoria (`socketStates`, `activeStatesBySocketId`, `trackedSockets`, `client.data.session`), cancelándose limpiamente en `handleDisconnect` y `onModuleDestroy`.

### 3.3 Revocación Distribuida Versionada (`minSecurityVersion`) y Corte Limpio en `AuthService.refresh`
- `logoutAll`, `changePassword`, `resetPassword` y `AdminService.setUserRole` publican JSON versionado `{ v: 1, userId, minSecurityVersion, reason, eventId, originInstanceId, ts }` en `auth:force_disconnect` (`db: 0`) sin invocar `markRevoked` (reservado exclusivamente a eliminación definitiva de cuenta).
- `AuthService.issueTokens` firma `refreshToken` con `{ sub, type: 'refresh', fid, sv, jti }`, y `AuthService.refresh` exige **corte limpio estricto** (`verifiedRefresh.type === 'refresh'`, `sub`, `fid` y `sv` entero `>= 0` obligatorios, idéntico al criterio de `JwtStrategy` en FASE 5.1), serializando bajo `pg_advisory_xact_lock` (`account-delete:${canonicalUserId}`) más barrera `postCheckUser` antes del `COMMIT`.

---

## 4. Revisión Final `6.3.7B.3.1` — Verificación Punto por Punto

| # | Punto auditado | Veredicto y evidencia técnica |
|---|---|---|
| 1 | **Refresh legacy sin `sv` no recupera credenciales revocadas** | **CONFIRMADO.** `AuthService.refresh` exige `typeof verifiedRefresh.sv === 'number' && Number.isInteger(verifiedRefresh.sv) && verifiedRefresh.sv >= 0`. Cualquier refresh legacy sin `sv` (incluso con `revokedAt === null` tras despliegue mixto o incremento directo de `securityVersion` en BD) recibe `401 Unauthorized` sin acuñar sucesores. Cubierto en `auth-session-revocation-race.spec.ts`. |
| 2 | **Refresh concurrente no genera tokens válidos tras revocación** | **CONFIRMADO.** `refresh`, `logoutAll`, `changePassword`, `resetPassword` y `AdminService.setUserRole` comparten `userAccountAdvisoryLockKey(userId)` en `$transaction` + validación `currentUser.securityVersion === expectedSecurityVersion` + reclamo CAS `revokedAt: null` + barrera `postCheckUser`. En ambos órdenes de llegada, ninguna credencial activa sobrevive a la revocación. |
| 3 | **JWT nuevo y sesión nueva válidos ante mensajes Redis retrasados** | **CONFIRMADO.** `shouldDisconnectSocketForVersion(socketSv, minSv)` solo desconecta `socketSv < minSv`, deduplicando además eco local por `originInstanceId + eventId`. Un mensaje Redis atrasado (`minSv = 2`) es un no-op frente a un socket nuevo (`sv = 2` o `sv = 3`), y `markRevoked` nunca se llama en revocaciones de sesión. |
| 4 | **Middleware rechaza conexiones antes de aceptar namespace** | **CONFIRMADO.** `server.use` valida JWT, `exp`, `isRevoked` y PostgreSQL antes de `Namespace._add` complete la aceptación: emite paquete Socket.IO `CONNECT_ERROR`, no inserta en `namespace.sockets` y no ejecuta `handleConnection`. |
| 5 | **Los seis eventos protegidos revalidan autorización** | **CONFIRMADO.** `join_room`, `typing`, `send_message`, `toggle_reaction`, `read_message` y `read_room` pasan por `executeProtectedEvent` → `revalidateSocketSession` (vigencia `tokenExp`, `isRevoked`, `users.findAuthSecurity` en PG) + verificación de pertenencia a la sala en `ChatService`. |
| 6 | **Barrera post-`await` no se confunde con rollback de escrituras ejecutadas** | **CONFIRMADO Y DOCUMENTADO.** `assertStillActivePostAwait` suprime únicamente efectos posteriores en el gateway (`ack` al cliente, `socket.join`, difusión `typing` o `messenger_summary`) si la sesión fue invalidada durante el `await`. Si la sesión era válida al iniciar p. ej. `send_message` y `ChatService.sendMessage` ya hizo `COMMIT` en PostgreSQL antes de la revocación, dicha escritura legítima previa **no** se revierte. |
| 7 | **Sockets revocados/expirados/inactivos/sin Pub/Sub no reciben mensajes privados** | **CONFIRMADO.** `RealtimeHub.emitToUser`, `emitToRoom` y `purgeStaleSocketsInRoom` purgan sockets con `tokenExp <= now` y validan `securityVersion` contra PostgreSQL antes de emitir a destinatarios locales, cubriendo pérdida total de `auth:force_disconnect` y sockets pasivos; además `scheduleSocketExpiryTimer` (`.unref()`) expulsa automáticamente sockets inactivos al vencer `exp`. |
| 8 | **Limpieza de salas, presencia y colas sin fugas** | **CONFIRMADO.** `evictRevokedSocket`, `handleDisconnect` y `onModuleDestroy` ejecutan `leaveAllManagedRooms` (`user:*`, `user_sv:*`, `room:*`), cancelan `expiryTimer`, limpian `socketStates`, `activeStatesBySocketId`, `trackedSockets` y `client.data.session`, y ejecutan `cleanupSocketPresenceIdempotent` una sola vez. Verificado con `jest --detectOpenHandles` (`0` handles abiertos). |
| 9 | **Compatibilidad del formato Redis legacy con eliminación de cuenta y despliegues entre versiones** | **CONFIRMADO.** `parseForceDisconnectPayload` acepta tanto JSON `{ v: 1, userId, minSecurityVersion, ... }` como texto plano legacy `userId`. `AccountDeletionService` / `BarAccountDeletionService` siguen invocando `forceDisconnect(userId)` sin opciones (texto plano → desconexión total de todos los sockets del usuario eliminado), y nodos previos en un despliegue gradual siguen pudiendo desconectar sesiones en nodos nuevos (y nodos antiguos ignoran JSON desconocido mientras PostgreSQL rechaza inmediatamente cualquier HTTP/WS revocado). |
| 10 | **Ausencia de bloqueos indefinidos** | **CONFIRMADO.** Advisory locks son estrictamente transaccionales (`pg_advisory_xact_lock`, liberados automáticamente al `COMMIT`/`ROLLBACK`) con orden canónico acíclico; `eventTail` en `ChatGateway` avanza en `finally` y acota `MAX_PENDING_EVENTS_PER_SOCKET = 32`; `onModuleDestroy` en `AccessRevocationService` acota `sub.quit()` con `Promise.race` de `1500 ms` + `.unref()`. |

---

## 5. Análisis de Rendimiento PostgreSQL por Evento (`typing` y `read_message`)

- **Consulta ejecutada en `revalidateSocketSession`:** `SELECT id, role, security_version FROM users WHERE id = $1 AND deleted_at IS NULL` (`UsersService.findAuthSecurity`), lectura puntual `O(1)` por clave primaria `users_pkey` sin joins ni bloqueos.
- **Coalescencia implementada en entregas salientes:** `RealtimeHub.validateRecipientCoalesced` agrupa validaciones concurrentes en el mismo ciclo de eventos para un mismo `userId` (p. ej. cuando `ChatService.broadcastMessage` emite consecutivamente `message` y `messenger_summary` al mismo destinatario, ejecutando **1 sola consulta** a `users` en lugar de 2).
- **Por qué NO se cachea `securityVersion` con TTL en eventos entrantes:** Cualquier caché local de `securityVersion` (incluso de `2–5 s`) reintroduciría una ventana en la que un socket revocado durante una caída de Redis Pub/Sub podría enviar mensajes o leer salas. Se prioriza revocación estricta de ventana cero.
- **Impacto real en Android `2.0.6` vs clientes de alta frecuencia:**
  - En Android `2.0.6` (verificado por lectura estática del código fuente móvil): el envío de mensajes, reacciones y marcado de lectura (`markRoomRead`) se realizan por **HTTP REST**; el cliente móvil **no invoca `emitTyping` en ninguna pantalla/ViewModel** ni emite `read_message`/`read_room` por WebSocket (solo emite `join_room` al entrar/reconectar a una conversación). Por tanto, el impacto de consultas WS sobre PostgreSQL desde Android `2.0.6` es prácticamente nulo.
  - **Limitación documentada bajo ráfagas de clientes web/futuros:** Si un cliente web futuro emite `typing` en cada pulsación sin *debounce* o `read_message` individual por mensaje en lugar de `read_room` por lote, cada evento WS generará `1` lectura PK en `users` + `1` lectura PK compuesta en `chat_participants` (+ validaciones de destinatarios conectados en sala). En `6.3.7E` se perfilará latencia bajo carga concurrente real y, de requerirse para clientes web, se recomienda *throttling* de `typing` (`>= 1.5–2 s`) en cliente/gateway y uso preferente de `read_room`.

---

## 6. Revisión de Reconexión de `ChatRealtimeClient` en Android `2.0.6` (Solo Lectura)

Se inspeccionó exclusivamente en modo lectura `app/src/main/java/com/drinkquest/app/data/chat/ChatRealtimeClient.kt` (líneas `86–192`) y su integración con `TokenStore` / `SessionTokenRefresher` y ViewModels (`InboxRealtimeBinder`, `ChatListViewModel`, `ChatThreadViewModel`, `FriendsViewModel`, `NotificationsViewModel`, `BusinessDrinksViewModel`, `BusinessReservationsViewModel`), **sin realizar ninguna modificación en Android**:

1. **Desconexión forzada desde servidor (`socket.disconnect(true)` tras revocación o expiración):**
   - Socket.IO v4 envía razón `"io server disconnect"`. En `io.socket:socket.io-client`, la desconexión explícita iniciada por el servidor **desactiva la reconexión automática de transporte** sobre esa instancia `Socket`, disparando `EVENT_DISCONNECT` (`línea 183`) de forma limpia y **sin bucle de reconexión**.
2. **Caída de red con token ya expirado o revocado:**
   - `IO.Options` configura `forceNew = true`, `reconnection = true`, `reconnectionAttempts = 8`, `reconnectionDelay = 2_000`, `reconnectionDelayMax = 20_000`, `timeout = 12_000` y `auth = mapOf("token" to token)` estático por instancia (`líneas 163–171`).
   - El middleware pre-handshake de `ChatGateway` rechaza cada intento con `EVENT_CONNECT_ERROR` (`líneas 186–191`, capturado con `runCatching` y `CONNECT_TIMEOUT_MS` en `líneas 107–110`), deteniéndose tras un máximo acotado de **8 intentos** con backoff exponencial sin cierres inesperados.
3. **Renovación legítima de JWT (`refresh`) vs revocación definitiva (`401`):**
   - `ChatRealtimeClient.init` observa `tokenStore.accessTokenFlow.distinctUntilChanged()` (`líneas 87–95`):
     - Cuando cualquier llamada HTTP dispara `SessionTokenRefresher` y rota el `accessToken`, `accessTokenFlow` emite el nuevo JWT, `ensureConnected()` detecta `connectedToken != token` (`línea 101`), recrea el `Socket` con el nuevo `token` y al conectar re-ejecuta automáticamente `emitJoinRoomLocked(activeRoomId)` (`líneas 177–181`).
     - Cuando la sesión fue revocada (`logoutAll`, `changePassword`, `resetPassword`, cambio de rol) y `POST /auth/refresh` responde `401`, `SessionTokenRefresher` limpia `tokenStore` → `accessTokenFlow` emite `null` → `ChatRealtimeClient.disconnect()` (`línea 90`) cierra definitivamente el socket.
   - **Nota operativa documentada:** Si la app permanece abierta y totalmente inactiva durante `> 15 min` (expiración natural del `accessToken` sin actividad HTTP), `scheduleSocketExpiryTimer` desconecta el socket expirado; la reconexión en tiempo real se restablece automáticamente en cuanto el usuario navega a una pantalla con `ensureConnected()` / realiza la siguiente petición HTTP que refresca `tokenStore`.
4. **Transición de despliegue para `refreshToken` legacy sin `sv`:**
   - Dado el corte limpio en `AuthService.refresh` (exigencia estricta de `sv` entero `>= 0`), cualquier sesión preexistente cuyo `refreshToken` hubiera sido emitido por una versión anterior al despliegue de `SEC-7A-05` recibirá `401 Unauthorized` una única vez al intentar refrescar tras expirar su `accessToken` de `15 min`, conduciendo limpiamente a pantalla de inicio de sesión en Android `2.0.6`.

---

## 7. Limitaciones Conocidas Registradas

1. **Operaciones en vuelo al instante exacto de revocación:**
   - Si una petición HTTP o un evento WebSocket inició su ejecución cuando la sesión era todavía válida (`sv` vigente) y su transacción en PostgreSQL alcanzó `COMMIT` milisegundos antes de que otra petición confirmara `logoutAll`/`changePassword`/`setUserRole`, dicha escritura previa **no se revierte retroactivamente**. En WebSocket, `assertStillActivePostAwait` garantiza únicamente que el socket revocado sea desconectado y no reciba el `ack` ni eventos posteriores.
2. **Entrega de eventos salientes multi-instancia y ventana microscópica en vuelo:**
   - En entregas locales (`RealtimeHub.emitToUser` / `emitToRoom`), se verifica expiración y `securityVersion` contra PostgreSQL inmediatamente antes de `socket.emit`. Existe únicamente la ventana física irreducible de microsegundos entre la lectura validada en PostgreSQL y la escritura en el buffer TCP local; además, si PostgreSQL no responde durante una emisión saliente, `RealtimeHub` opera *fail-closed* omitiendo la entrega en tiempo real (el mensaje persiste en BD y se recupera por historial HTTP). La difusión ordinaria de chat entre usuarios conectados a réplicas distintas sigue sujeta a topología mono-instancia o futura adopción de `@socket.io/redis-adapter`.
3. **Rendimiento de revalidación PostgreSQL por evento:**
   - Cada evento WS entrante y cada lote de entrega saliente local consulta `users` por PK sin caché con TTL para mantener ventana cero de revocación; bajo clientes futuros que emitan `typing` o `read_message` a alta frecuencia sin *debounce*, aumentará proporcionalmente el QPS de lecturas PK en PostgreSQL (ver § 5).
4. **Alcance estricto respetado:**
   - No se modificaron privacidad global de `presence` (`SEC-7A-10`), limpieza de `deviceToken` FCM en cambio/reset de contraseña (`SEC-7A-09`), `logout` individual de access token (`SEC-7A-19`), validación DTO de payloads de chat (`SEC-7A-06`), QR (`SEC-7A-11`) ni los 13 tests fallidos preexistentes de `bar-missions` (`SEC-7A-23`).

---

## 8. Archivos Incluidos en el Cierre de `SEC-7A-05` (`14` archivos)

| Archivo | Estado | Propósito |
|---|---|---|
| `src/common/auth/session-security.util.ts` | **Nuevo** | Normalización canónica de `userId`, huellas irreversibles SHA-256, `userAccountAdvisoryLockKey` compartido y predicado monótono `shouldDisconnectSocketForVersion` |
| `src/common/auth/access-revocation.service.ts` | Modificado | Soporte versionado `ForceDisconnectOptions` (`minSecurityVersion`, `reason`, `eventId`), deduplicación local, compatibilidad texto plano legacy y cierre acotado con `.unref()` |
| `src/common/realtime/realtime-hub.service.ts` | Modificado | Registro con `securityVersion` + `tokenExp`, validación previa en entregas salientes (`emitToUser`, `emitToRoom`, `purgeStaleSocketsInRoom`) con coalescencia y `leaveAllManagedRooms` |
| `src/sockets/ws-gateway-exception.filter.ts` | **Nuevo** | Filtro WS para `ChatGateway` que emite eventos `exception` estructurados sin exponer stack traces internos |
| `src/sockets/chat.gateway.ts` | Modificado | Middleware `server.use` pre-handshake, revalidación en los 6 eventos protegidos, cola FIFO por socket, barrera post-`await`, temporizador de expiración `.unref()` y limpieza sin fugas |
| `src/modules/users/users.service.ts` | Modificado | `findAuthSecurity` selecciona `{ id, role, securityVersion }` sobre usuarios activos (`deletedAt: null`) |
| `src/modules/auth/strategies/jwt.strategy.ts` | Modificado | Defensa en profundidad ante `type === 'refresh'`, expiración `exp`, normalización de `sub` y validación de `Role` |
| `src/modules/auth/auth.service.ts` | Modificado | Revocación distribuida versionada en `logoutAll`/`changePassword`/`resetPassword`, exigencia estricta de `sv` en `refresh` (corte limpio), `pg_advisory_xact_lock` y barrera `postCheckUser` |
| `src/modules/admin/admin.service.ts` | Modificado | Revocación local y distribuida versionada (`minSecurityVersion`, `reason: 'admin_role_change'`) en `setUserRole` |
| `src/modules/admin/admin-role-security.spec.ts` | Modificado | Verificación de propagación versionada en cambio administrativo de rol (`67/67 PASS`) |
| `src/common/auth/access-revocation.service.spec.ts` | Modificado | `14` pruebas unitarias de pub/sub versionado, deduplicación, retrocompatibilidad legacy y denylist |
| `src/sockets/chat-gateway-security.spec.ts` | **Nuevo** | `20` pruebas de handshake real Socket.IO `4.8`, bloqueo de los 6 eventos, ráfagas, entrega saliente ante pérdida de Pub/Sub, expiración inactiva, formato Redis legacy y limpieza sin fugas |
| `src/modules/auth/auth-session-revocation-race.spec.ts` | **Nuevo** | `7` pruebas de revocación distribuida, carreras `refresh ↔ logoutAll / changePassword / resetPassword / setUserRole` y rechazo estricto de `refresh` legacy sin `sv` |
| `docs/FASE6_3_7B3_SESSION_WEBSOCKET_SECURITY_FIX.md` | **Nuevo** | Acta técnica integral de implementación y cierre local `6.3.7B.3` / `6.3.7B.3.1` (`SEC-7A-05`) |

**Migraciones de base de datos:** **Ninguna** (`0` cambios en `prisma/schema.prisma`).

---

## 9. Resultados Finales de Pruebas y Pendientes para `6.3.7E`

| Suite / Verificación | Comando | Resultado |
|---|---|---|
| Focalizada Auth / WS / Chat | `npx jest src/sockets src/common/auth src/modules/auth src/modules/chat --runInBand --detectOpenHandles` | **14/14 suites PASS — 109/109 pruebas PASS** (`0` handles abiertos; `41` pruebas en las 3 suites de `SEC-7A-05`, **`+32` nuevas netas**) |
| Regresión Admin (`SEC-7A-02`) | `npx jest src/modules/admin --runInBand` | **4/4 suites PASS — 67/67 pruebas PASS** |
| Regresión Stripe (`SEC-7A-01`) | `npx jest src/modules/payments --runInBand` | **5/5 suites PASS — 75/75 pruebas PASS** |
| Suite completa del backend | `npx jest --runInBand` | **76 suites PASS**, 2 FAIL preexistentes (`bar-missions`, `SEC-7A-23`), 1 omitida (`79` total) — **633 PASS**, **13 FAIL preexistentes**, **11 omitidas** (`657` total; baseline `601 / 13 / 11`, **`+32 PASS`, `0` regresiones**) |
| TypeScript estricto | `npx tsc --noEmit` | **Exit code `0`** (`0` errores) |
| TypeScript build (`dist`) | `npx tsc -p tsconfig.build.json --noEmit` | **Exit code `0`** (`0` errores) |

### Distinción estricta: Mocks / Integración en Memoria vs Pruebas Reales Pendientes (`6.3.7E`)
- **Validado hoy con mocks e integración aislada en memoria (sin conexiones reales a servicios externos):**
  - Mocks unitarios deterministas (`JwtStrategy`, `AccessRevocationService`, `WsGatewayExceptionFilter`, `session-security.util`).
  - Pipeline real `Namespace._add` de `socket.io` `4.8.1` en memoria, bus Redis Pub/Sub simulado multi-réplica (`replicaA` / `replicaB`) y arnés transaccional en memoria con colas `pg_advisory_xact_lock` y modo sin lock SQL.
- **Pendientes conservados para validación con infraestructura real en `6.3.7E`:**
  1. **PostgreSQL real:** Concurrencia física multi-conexión de `pg_advisory_xact_lock` en carreras `POST /auth/refresh` ↔ `logout-all` / `change-password` / `PATCH /admin/users/:id/role`, y perfilado de latencia de `users.findAuthSecurity` bajo ráfagas WS.
  2. **Redis real multi-instancia:** Dos procesos NestJS reales suscritos a `auth:force_disconnect` (`db: 0` / TLS) verificando desconexión selectiva cruzada y preservación de sesiones nuevas tras re-login inmediato.
  3. **Transporte WebSocket real E2E:** Handshake `CONNECT_ERROR`, expiración en inactividad y reconexión con cliente Socket.IO real contra backend levantado en entorno controlado.
