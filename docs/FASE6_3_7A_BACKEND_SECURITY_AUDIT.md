# FASE 6.3.7A — Auditoría de Seguridad del Backend (`01f49e0`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7A` — Auditoría estática y revisión documental de seguridad  
**Backend oficial:** `C:\Users\Beto\Documents\vesper\backend`  
**Commit auditado (`HEAD`):** `01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38` (`01f49e0`)  
**Cliente móvil de referencia:** Android `2.0.6` (`versionCode 16`, commit `eb6bfdd`, suite `248/248 PASS`, cerrado en `6.3.6F`)  
**Alcance ejecutado:** Exclusivamente auditoría estática de código, pruebas (`69` suites `.spec.ts`) y actas previas (`6.3.3H`, `6.3.4`, `6.3.5A–E.6`, `6.3.6A–F`). **Cero** modificaciones de código funcional, dependencias, variables, migraciones o infraestructura; **cero** conexiones a bases de datos o pruebas contra producción.

---

## 1. Confirmación de Contexto y Estado Git (Solo Lectura)

Se verificó el estado de ambos repositorios locales sin ejecutar `git fetch`, `git pull`, `git push`, `git checkout` ni alterar archivos rastreados:

### 1.1 Repositorio Backend (`C:\Users\Beto\Documents\vesper\backend`)

| Propiedad | Valor verificado |
|---|---|
| Rama activa | `main` (tracking `origin/main` → `https://github.com/albertorc103-prog/drinkquest-api.git`) |
| `HEAD` local | `01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38` (`01f49e0`) |
| Mensaje `HEAD` | `docs(fase6.3.3f): avoid self-referential tip SHA in release report` |
| Paridad con Render | **Exacta** — coincide con el último commit desplegado conocido en producción (`01f49e0`) |
| Modificaciones en archivos versionados (`git diff`) | **0 archivos modificados** (árbol de código `src/`, `prisma/`, `test/` 100 % limpio) |
| Archivos no rastreados (`untracked` previos a 6.3.7A) | `33` archivos exclusivamente documentales y de auditoría RO: `28` actas en `docs/FASE6_3_3H..FASE6_3_5E6.md` y `5` scripts/README de solo lectura en `tools/fase6-3-5*` |

### 1.2 Repositorio Raíz / Android (`C:\Users\Beto\Documents\vesper`)

| Propiedad | Valor verificado |
|---|---|
| Rama activa | `integration/android-account-deletion` |
| `HEAD` local | `eb6bfdd7c2cb4b2f958e46cb732c692157592a3d` (`eb6bfdd`) |
| Mensaje `HEAD` | `fix(android): finalize account deletion, session revocation and remember me` |
| Diferencias preexistentes intactas | `1` archivo con diff solo de whitespace (`UserBarMedalDetailViewModel.kt`) + `17` punteros documentales `docs/FASE6_3_5*.md` no rastreados; `/backend/` ignorado por `.gitignore` raíz |

---

## 2. Revisión Técnica por Dominio (15 Áreas Auditadas)

### 2.1 JWT, Refresh, `securityVersion` y `logout-all`
- **Fortalezas verificadas (`auth.service.ts`, `jwt.strategy.ts`):**
  - Firma explícita `HS256` con secretos separados (`auth.accessSecret` 15m y `auth.refreshSecret` 7d) e `ignoreExpiration: false`.
  - `JwtStrategy.validate` consulta `accessRevocation.isRevoked(payload.sub)`, exige `payload.sv` entero `>= 0`, verifica en PostgreSQL `deletedAt: null` y `user.securityVersion === payload.sv`, y **recarga `role` y `permissions` desde BD** (no confía en el rol dentro del JWT).
  - Los `refreshToken` se almacenan como `sha256(token)`. `refresh()` utiliza reclamo condicional atómico (`updateMany({ where: { id: stored.id, revokedAt: null } })`), rota el par dentro de la misma `familyId`, contempla ventana de carrera de red (`REFRESH_RACE_GRACE_MS = 10_000`) y revoca toda la familia (`revokeFamily`) ante reutilización fuera de ventana (validado en producción en `6.3.5A` casos 9–12).
  - `logoutAll`, `changePassword` y `resetPassword` incrementan atómicamente `securityVersion` y revocan todos los `refreshToken` activos del usuario.
- **Brechas detectadas:**
  - `auth.config.ts` define secretos por defecto (`'dev_access_secret_change_in_production'`) sin fallar en arranque cuando `NODE_ENV === 'production'` (**`SEC-7A-10`**).
  - `POST /auth/verify-email` busca globalmente códigos numéricos de 6 dígitos (`10^6` combinaciones) sin acotar por usuario ni contabilizar intentos fallidos por código (**`SEC-7A-08`**).
  - `POST /auth/logout` revoca la `familyId` del refresh token pero no invalida el `accessToken` actual (ventana residual de hasta 15m por ausencia de `jti`) (**`SEC-7A-19`**).

### 2.2 WebSocket (`ChatGateway`) con Tokens Revocados
- **Fortalezas verificadas (`chat.gateway.ts`):**
  - `handleConnection` exige token JWT en `handshake.auth.token` o `Authorization`, verifica firma `HS256`, consulta `accessRevocation.isRevoked(sub)` y compara `user.securityVersion === payload.sv`.
- **Brechas detectadas:**
  - La validación ocurre en `handleConnection` asíncrono *después* de completar el handshake de Socket.IO (permitiendo una conexión transitoria breve antes del `disconnect`, observada en `6.3.5B` `R7` y `6.3.5D.5` `W2`), en lugar de rechazar en middleware `server.use(...)` (**`SEC-7A-05`**).
  - Ninguno de los 6 `@SubscribeMessage` (`join_room`, `typing`, `send_message`, `toggle_reaction`, `read_message`, `read_room`) revalida expiración del token, `securityVersion`, `isRevoked` ni comprueba siquiera `if (!userId)` durante la carrera asíncrona inicial de `handleConnection` (**`SEC-7A-05`**).
  - `this.server.emit('presence', { userId, online })` difunde en broadcast global la conexión/desconexión de todo usuario a todos los clientes del namespace `/chat`, ignorando `profileVisibility: PRIVATE` y bloqueos `UserBlock` (**`SEC-7A-10`**).

### 2.3 Revocación Distribuida mediante Redis
- **Fortalezas verificadas (`access-revocation.service.ts`):**
  - Implementa denylist temporal `auth:revoked:{userId}` (`SET ... EX 960`) y canal pub/sub `auth:force_disconnect` con cliente `subscriber` dedicado (`client.duplicate({ lazyConnect: true })`) y listeners de error adjuntados antes de `subscribe`.
  - Diseño *fail-open* controlado en `isRevoked`: si Redis falla, retorna `false` y `JwtStrategy` aplica el respaldo autoritativo en PostgreSQL (`securityVersion` + `deletedAt`).
- **Brechas detectadas:**
  - **`AuthService.logoutAll`, `changePassword` y `resetPassword` NO invocan `accessRevocation.forceDisconnect(userId)` ni `markRevoked(userId)`**; solo llaman `this.realtime.disconnectUser(userId)` (memoria local del proceso actual), y `ConfigurableIoAdapter` no usa `@socket.io/redis-adapter`. En despliegues con >1 instancia, los WebSockets en otras réplicas permanecerían abiertos e interactivos (**`SEC-7A-05`**).
  - La recepción independiente de mensajes por el `subscriber` en Redis gestionado aún carece de prueba empírica aislada (`PARTIAL` en `6.3.5B`/`C`/`D`) (**`SEC-7A-16`**).

### 2.4 FCM después de `logout-all`
- **Fortalezas verificadas (`auth.service.ts`, `fcm.service.ts`):**
  - `logoutAll` ejecuta `prisma.deviceToken.deleteMany({ where: { userId } })` y `AccountDeletionService` / `BarAccountDeletionService` purgan todos los `deviceToken` por cascada/transacción.
  - `FcmService` limpia automáticamente tokens obsoletos (`registration-token-not-registered` / `invalid-registration-token`).
- **Brechas detectadas:**
  - **`changePassword` y `resetPassword` NO eliminan `deviceToken`**, a pesar de ser flujos de rotación por compromiso de credenciales; dispositivos ajenos previos continuarían recibiendo notificaciones push FCM de chat que incluyen `title` y `body` completos en `data` (**`SEC-7A-09`**).
  - En `logoutAll`, `deviceToken.deleteMany` ocurre fuera de la transacción `bumpSecurityAndRevokeAll` (**`SEC-7A-09`**).

### 2.5 Permisos de Usuarios sin Email Verificado (`emailVerified`)
- **Estado actual confirmado:**
  - El campo `User.emailVerified` (`@default(false)`) se actualiza en `POST /auth/verify-email` y se informa al cliente en `GET /auth/me` y `GET /users/me`, pero **no existe ningún guard ni validación en servicios de negocio** que restrinja capacidades a cuentas con `emailVerified === false` (**`SEC-7A-13`**).
  - Cuentas recién creadas sin verificar correo pueden publicar en feed, comentar, enviar solicitudes de amistad, chatear, subir archivos a R2, reseñar lugares o registrar actividad comercial `BAR`.

### 2.6 Roles `USER`, `BAR`, `ADMIN` y `SUPER_ADMIN`
- **Fortalezas verificadas:**
  - Separación de `RolesGuard` y `PermissionsGuard` con permisos recargados desde BD en cada petición HTTP (`JwtStrategy`).
  - Flujos de eliminación separados estrictamente por rol (`POST /users/me/delete` rechaza `BAR` y `ADMIN`/`SUPER_ADMIN`; `DELETE /admin/bars/:barId` exige `MANAGE_BARS`).
- **Brechas detectadas:**
  - **Escalamiento de privilegios (`ADMIN` → `SUPER_ADMIN`)**: `PATCH /admin/users/:id/role` solo exige `MANAGE_USERS` (concedido a `Role.ADMIN`), carece de DTO y permite a un `ADMIN` asignarse `Role.SUPER_ADMIN` o alterar otros administradores sin revocar sesiones (**`SEC-7A-02`**).
  - **Exposición de PII entre usuarios**: `GET /users/:id` devuelve `email`, `emailVerified` y `coins` de cualquier perfil `PUBLIC` a cualquier usuario autenticado, sin respetar `UserBlock` (**`SEC-7A-03`**).
  - **Ausencia de `RolesGuard` en rutas específicas y TOCTOU en QR**: `POST /qr/redeem` no restringe a `Role.USER` y contiene una condición de carrera TOCTOU en `qrSession.update`; `POST /uploads/direct` permite a `Role.USER` subir en carpetas `'drinks' | 'promotions' | 'medals'`; `RolesGuard` devuelve siempre mensaje de cuenta de negocio incluso cuando el endpoint requiere `Role.USER` (**`SEC-7A-11`**).

### 2.7 Health y Exposición de Metadatos
- **Brechas detectadas (`health.controller.ts`, `mail.service.ts`):**
  - `GET /api/v1/health` es público, tiene `@SkipThrottle()` y en **cada petición** ejecuta `SELECT 1` en PG, `redis.ping()` y `mail.verifyConnection()`, disparando peticiones HTTPS en vivo a `https://api.brevo.com/v3/account` (y `/v3/senders`) con `BREVO_API_KEY` (**`SEC-7A-07`**).
  - Expone públicamente `mailDetail` (presencia, validez de prefijo, longitud exacta `len` de la API key y remitente `from`) y, en caso de fallo 503, el arreglo `missingEnv` con nombres exactos de secretos faltantes (**`SEC-7A-07`**).

### 2.8 CORS y Orígenes Rechazados
- **Fortalezas verificadas (`cors.util.ts`, `6.3.3H` §4):**
  - Los orígenes web oficiales (`https://drinkquest.app`, `https://www.drinkquest.app`) reciben `204` con cabeceras correctas, y orígenes externos (`https://evil.example`) **no** reciben `Access-Control-Allow-Origin` (bloqueo efectivo en navegador).
- **Brechas detectadas:**
  - `mergeCorsOrigins` incluye siempre `DEFAULT_DEV_CORS_ORIGINS` (`localhost:3000/3001`, `127.0.0.1:3000/3001`, `10.0.2.2:3000`) con `credentials: true` incluso en `NODE_ENV === 'production'` (**`SEC-7A-10`**).
  - `createOriginValidator` invoca `callback(new Error(\`CORS: origin not allowed: ${origin}\`))`, provocando respuestas **HTTP 500** ante orígenes rechazados (**`SEC-7A-14`**).

### 2.9 Rate Limiting y Configuración Proxy
- **Fortalezas verificadas:**
  - `ThrottlerGuard` registrado globalmente (`APP_GUARD`, 120 req/min por defecto) con límites estrictos en `login` (15/min), `register` (8/min), `forgot-password` (5/min), `reset-password` (10/min) y `commercial-leads` (5/10min).
- **Brechas detectadas:**
  - `app.set('trust proxy', true)` booleano en producción confía en cualquier cadena `X-Forwarded-For`, permitiendo falsificar `req.ip` enviando `X-Forwarded-For` arbitrario y eludir todo rate limiting basado en IP (**`SEC-7A-04`**).
  - `@SkipThrottle()` aplicado a nivel de clase en `FeedController` desactiva rate limiting en creación de posts y comentarios (**`SEC-7A-14`**).
  - `ThrottlerModule` usa almacenamiento en memoria del proceso en vez de Redis (**`SEC-7A-20`**) y falta prueba HTTP real `429` (**`SEC-7A-18`**).

### 2.10 Sanitización de Logs y Errores
- **Fortalezas verificadas:**
  - `GlobalExceptionFilter` oculta trazas y mensajes internos en errores HTTP `500` hacia el cliente (`Internal server error`), y `AuthService.login` utiliza `emailHash` (16 hex chars de SHA-256).
  - `redis-url.util.ts` enmascara credenciales mediante huella SHA-256 parcial (`sensitiveFingerprint`).
- **Brechas detectadas:**
  - `MailService` escribe en logs los primeros 12 caracteres de `BREVO_API_KEY` (`brevoKeyPrefix`) al iniciar, y tanto `MailService` como `AuthService` registran correos de usuarios en texto plano en eventos de verificación/recuperación (**`SEC-7A-12`**).
  - `AuthService.resendVerification` propaga `err.message` sin sanitizar en `BadRequestException` para fallos no-HTTP de correo (**`SEC-7A-12`**).
  - `GlobalExceptionFilter` invoca `host.switchToHttp()` sin comprobar `host.getType()`, lanzando `TypeError` cuando `ChatGateway` emite `ForbiddenException` sobre WebSocket (**`SEC-7A-12`**).
  - `LoggerModule` escribe en archivos locales `logs/error.log` y `logs/combined.log` sin rotación (**`SEC-7A-12`**).

### 2.11 Validación DTO y Propiedades No Permitidas
- **Fortalezas verificadas:**
  - `ValidationPipe` global configurado con `whitelist: true` y `forbidNonWhitelisted: true` en `main.ts`, con cobertura sólida en `auth`, `commercial-leads`, `promotions`, `special-drinks`, `qr`, `venue-events`, `rooftop-packages` y `places`.
- **Brechas detectadas:**
  - **16 endpoints HTTP** en 7 controladores (`bars`, `chat`, `feed`, `friends`, `admin`, `magazine`, `notifications`) y **6 eventos WS** en `ChatGateway` tipan `@Body()` / `@MessageBody()` con objetos inline, interfaces o `Record<string, unknown>`, eludiendo por completo `ValidationPipe` (`BarsService.updateProfile` persiste strings sin límite ni validación de tipo/URL) (**`SEC-7A-06`**).
  - `enableImplicitConversion: true` convierte `"false"` en `true` en propiedades `@IsBoolean()` sin `@Transform` explícito (**`SEC-7A-06`**).
  - Pendiente suite HTTP in-process que valide `forbidNonWhitelisted` en runtime (**`SEC-7A-18`**).

### 2.12 Idempotencia de Commercial Leads
- **Fortalezas verificadas (`commercial-leads.service.ts`, cerrado en `6.3.5E.6`):**
  - `CreateCommercialLeadDto` estricto (`@MaxLength`, `@Equals(true)` en `acceptPrivacy`), honeypot silencioso (`website`), normalización canónica, bloqueo transaccional `pg_advisory_xact_lock`, doble control (`idempotencyKey` + `dedupeKey` diario UTC), manejo de carrera `P2002` y respuesta uniforme `{ received: true }`. Ruta admin `GET /admin/commercial-leads` protegida con `JwtAuthGuard + PermissionsGuard (MANAGE_BARS)` (validada 401/401/403 en `6.3.5E.6`).
- **Brechas detectadas:**
  - Cuando el cliente envía header `Idempotency-Key`, la búsqueda `where: { idempotencyKey }` es global y no compara el hash del payload (`dedupeKey`): si dos envíos distintos reutilizan la misma clave, el segundo se descarta silenciosamente devolviendo `{ received: true }`; además falta telemetría estructurada por rama (`created` / `idempotent` / `deduped` / `honeypot`) (**`SEC-7A-15`**).

### 2.13 Permisos Explorer (`EXPLORER`), Mixologist (`INTERMEDIATE`) y Legend (`LEGEND`)
- **Fortalezas verificadas (`subscription-plan.util.ts`, `bar-access.service.ts`, servicios de dominio):**
  - Todos los servicios operativos de negocio (`BarAccessService`, `PromotionService`, `SpecialDrinksService`, `QrService`, `VenueEventsService`, `RooftopPackagesService`, `ReservationsService`, `BarMissionsService`) resuelven el bar y su `BarSubscription` **en vivo desde PostgreSQL** mediante `ownerUserId = user.sub`, validando tanto vigencia (`ACTIVE` / `TRIAL` no vencido vs `SUSPENDED` / `CANCELED` / `PAST_DUE`) como entitlements por plan:
    - **Explorer**: hasta 15 bebidas catálogo QR (`explorerQrDrinkLimit`), hasta 3 promociones activas estándar (`activePromotionLimitForPlan`), KPIs básicos diarios (`shapeAnalyticsForPlan` recorta tendencias, horas pico y audiencia en servidor).
    - **Mixologist (`INTERMEDIATE`)**: bebidas especializadas hasta 3 comunes (0 raras/épicas/legendarias), tendencias 7 días + horas pico + top 3 bebidas, misiones de bar (`BAR_MISSIONS`).
    - **Legend (`LEGEND`)**: bebidas especializadas (`5C/3R/2E/1L`), analítica avanzada completa (top 8 + audiencia), eventos temáticos, prioridad/boost de promociones y mapa, Magazine `Fuerte` (tope 5) y `ParaDate` (tope 5), Rooftop, Reservaciones, Eventos publicitarios (`VenueEvents`) y medalla personalizada (`BAR_CUSTOM_MEDAL`).
- **Brechas detectadas:**
  - **IDOR crítico/alto en `POST /bars/subscription/sync`**: permite sincronizar un `checkoutSessionId` de Stripe sin verificar que pertenezca al `barId` ni al `stripeCustomerId` del solicitante (**`SEC-7A-01`**).
  - Los claims SaaS dentro del JWT (`subscriptionPlan`, `promoEnabled`, etc.) tienen 15m de caché informativa en `GET /auth/me` (**`SEC-7A-19`**), y `activePromotionLimitForPlan` retorna `null` (ilimitado) para Mixologist y Legend; asimismo conviene documentar formalmente que `promoEnabled = true` en `EXPLORER` es coherente con su cupo de 3 promociones estándar (**`SEC-7A-20`**).

### 2.14 Eliminación `USER`/`BAR` y `StorageDeletionJob`
- **Fortalezas verificadas (`account-deletion.service.ts`, `bar-account-deletion.service.ts`, validado en PG en `6.3.5C.4` y `6.3.5D.6`):**
  - Reautenticación obligatoria con contraseña, bloqueo por rol, lock transaccional `pg_advisory_xact_lock`, anonimización de mensajes en salas compartidas (`senderId = null`, `body = ''`), cierre lógico del `Bar` (`isActive = false`, `deletedAt`, `ownerUserId = null`, suscripción `CANCELED` con `qrEnabled = false` y `promoEnabled = false`), outbox `StorageDeletionJob` y `SubscriptionCancellationJob` con backoff exponencial, `AccountDeletionAudit` sin PII de email, y denylist + `forceDisconnect` en Redis.
- **Brechas detectadas:**
  - `wipeUserOwnedData` elimina todas las filas de `upload_assets` (`ownerUserId`) **sin antes agregar sus `objectKey` al outbox `StorageDeletionJob`**, dejando huérfanos en R2 avatares previos reemplazados o subidas huérfanas; en `BarAccountDeletionService` tampoco se recolectan `feedPost` del titular BAR ni activos subidos por el local en `promotions/` o `drinks/` (**`SEC-7A-09`**).
  - La ejecución física contra un bucket R2 con archivos de prueba reales permanece pendiente de validación aislada (**`SEC-7A-17`**).

### 2.15 Compatibilidad y Seguridad de `REDIS_URL`
- **Fortalezas verificadas (`redis-url.util.ts`, `redis.module.ts`, `6.3.3H`):**
  - `parseRedisUrlCompatible` usa `url.parse` alineado con `ioredis` sin doble `decodeURIComponent`, **fuerza `db: 0`** ignorando sufijos `/22` incompatibles con Render Key Value / Upstash (cero errores `SELECT 22`), activa `tls: { rejectUnauthorized: true }` en `rediss://`, evita la sobrecarga defectuosa `new Redis(url, { db: 0 })` y enmascara credenciales en logs.
- **Brechas detectadas:**
  - Si en `production` faltara `REDIS_URL` cae silenciosamente a `localhost:6379` (no está en `requiredEnvKeys`), ni emite advertencia si se usa `redis://` sin TLS hacia un endpoint externo (**`SEC-7A-10`**, **`SEC-7A-20`**); además las claves `online:{userId}` carecen de TTL ante reinicios abruptos (**`SEC-7A-15`**).

---

## 3. Matriz Consolidada de Riesgos y Clasificación Detallada

> **Criterio metodológico (Apartado 3):** Se distinguen estrictamente **Vulnerabilidades confirmadas** (12), **Errores funcionales / diseño de seguridad** (3), **Cobertura insuficiente** (3) y **Deuda técnica** (2). **Ninguna prueba pendiente se clasifica como vulnerabilidad confirmada.**

### 3.1 Resumen Ejecutivo (Matriz de Riesgos)

| ID | Categoría | Dominio | Resumen del hallazgo | Severidad | Estado | Impacto Android 2.0.6 | Subfase |
|---|---|---|---|---|---|---|---|
| `SEC-7A-01` | Vulnerabilidad | Planes BAR / Stripe | IDOR / falta de validación de propiedad de `sessionId` en `POST /bars/subscription/sync` | **Alta** | Confirmado | Ninguno | `6.3.7B` |
| `SEC-7A-02` | Vulnerabilidad | Roles ADMIN | `ADMIN` puede auto-escalarse a `SUPER_ADMIN` en `PATCH /admin/users/:id/role` sin DTO ni revocación | **Alta** | Confirmado | Ninguno | `6.3.7B` |
| `SEC-7A-03` | Vulnerabilidad | Privacidad / Roles | `GET /users/:id` expone `email` y `coins` de otros usuarios e ignora `UserBlock` | **Alta** | Confirmado | Compatible (campos nullable en APK) | `6.3.7C` |
| `SEC-7A-04` | Vulnerabilidad | Rate Limit / Proxy | `trust proxy: true` booleano permite eludir `ThrottlerGuard` falsificando `X-Forwarded-For` | **Alta** | Confirmado | Ninguno | `6.3.7D` |
| `SEC-7A-05` | Vulnerabilidad | WebSocket / Redis | Conexión WS antes de auth en handshake, sin revalidación por evento y sin pub/sub Redis en `logoutAll`/`changePassword`/`resetPassword` | **Media-Alta** | Confirmado | Compatible | `6.3.7B` |
| `SEC-7A-06` | Vulnerabilidad | Validación DTO | 16 endpoints HTTP y 6 eventos WS usan tipos inline saltándose `ValidationPipe`; conversión implícita booleana | **Media-Alta** | Confirmado | Requiere cotejo con `ApiDtos.kt` | `6.3.7D` |
| `SEC-7A-07` | Vulnerabilidad | Health / Metadatos | `/api/v1/health` sin throttle dispara llamadas en vivo a Brevo y expone `mailDetail` y `missingEnv` | **Media** | Confirmado | Compatible (`Map<String, Any?>`) | `6.3.7C` |
| `SEC-7A-08` | Vulnerabilidad | Auth / OTP | `POST /auth/verify-email` busca códigos de 6 dígitos globalmente sin acotar usuario ni limitar intentos por código | **Media** | Confirmado | Compatible (APK envía Bearer) | `6.3.7B` |
| `SEC-7A-09` | Vulnerabilidad | FCM / Borrado R2 | `changePassword`/`resetPassword` conservan tokens FCM; borrado `USER`/`BAR` deja huérfanos `uploadAsset` en R2 | **Media** | Confirmado | Compatible | `6.3.7C` |
| `SEC-7A-10` | Vulnerabilidad | CORS / Config / WS | `localhost` permitido en CORS prod con credenciales, secretos JWT fallback en prod y broadcast global de `presence` | **Media** | Confirmado | Compatible | `6.3.7C` |
| `SEC-7A-11` | Vulnerabilidad | Roles / QR / Uploads | `POST /qr/redeem` sin `@Roles(USER)` + carrera TOCTOU; `uploads/direct` permite carpetas comerciales a `USER` | **Media** | Confirmado | Compatible | `6.3.7B` |
| `SEC-7A-12` | Vulnerabilidad | Logs / Errores | Prefijo de `BREVO_API_KEY` y emails en logs, `err.message` crudo en `resend-verification`, crash de `GlobalExceptionFilter` en WS | **Baja-Media** | Confirmado | Ninguno | `6.3.7C` |
| `SEC-7A-13` | Error funcional | Email verificado | Cuentas con `emailVerified = false` tienen permisos completos sin restricción en acciones sensibles | **Media** | Confirmado | Requiere bloqueo selectivo `403` | `6.3.7D` |
| `SEC-7A-14` | Error funcional | CORS / Throttle | Rechazo CORS lanza `HTTP 500` y `@SkipThrottle()` en `FeedController` exime escrituras | **Baja-Media** | Confirmado | Ninguno | `6.3.7D` |
| `SEC-7A-15` | Error funcional | Leads / Presencia | `Idempotency-Key` global en Commercial Leads descarta payloads distintos; `online:{userId}` sin TTL en Redis | **Baja-Media** | Confirmado | Ninguno | `6.3.7D` |
| `SEC-7A-16` | Cobertura insuf. | Redis Pub/Sub | Recepción real del subscriber `auth:force_disconnect` no verificada de forma independiente en cloud | **Media** *(no vuln.)* | **Pendiente de prueba** | Ninguno | `6.3.7E` |
| `SEC-7A-17` | Cobertura insuf. | Storage Jobs | Purga física S3/R2 de `StorageDeletionJob` con objetos reales no ejecutada aún en entorno aislado | **Media** *(no vuln.)* | **Pendiente de prueba** | Ninguno | `6.3.7E` |
| `SEC-7A-18` | Cobertura insuf. | Suite E2E HTTP | Ausencia de suite HTTP in-process que valide `429` y `400 forbidNonWhitelisted` con pipeline real | **Baja-Media** *(no vuln.)* | **Pendiente de prueba** | Ninguno | `6.3.7E` |
| `SEC-7A-19` | Deuda técnica | JWT / Logout | `POST /auth/logout` no invalida `accessToken` por `jti` (15m residuales) ni recibe `fcmToken`; claims BAR 15m en `/auth/me` | **Baja-Media** | Confirmado | Compatible si `fcmToken` opcional | `6.3.7D` |
| `SEC-7A-20` | Deuda técnica | Infra / Planes BAR | `Throttler` en memoria local, sin warning `redis://` público en prod, y tope `null` de promos en Mixologist/Legend | **Baja** | Confirmado / Decisión | Ninguno | `6.3.7D` |

---

### 3.2 Fichas Técnicas Detalladas (10 Atributos por Hallazgo)

#### `SEC-7A-01` — [Vulnerabilidad Confirmada] Falta de verificación de titularidad en sincronización manual de Stripe
- **Archivo y función:** `src/modules/payments/bar-stripe-checkout.service.ts` (`syncSubscriptionFromStripe`, l. 101–156); `src/modules/payments/stripe-subscription-sync.service.ts` (`applyStripeSubscription`, l. 27–86); `src/modules/bars/bars.controller.ts` (`syncSubscription`, l. 56–61).
- **Evidencia:** `syncSubscriptionFromStripe` ejecuta `stripe.checkout.sessions.retrieve(checkoutSessionId)` sin comprobar que `session.client_reference_id === bar.id`, `session.metadata?.barId === bar.id` ni `session.customer === local.stripeCustomerId`. Luego invoca `applyStripeSubscription(sub, bar.id)`, donde `const barId = stripeSub.metadata?.barId || fallbackBarId`. Si `stripeSub.metadata.barId` apunta a otro bar, muta una suscripción ajena; si no existe `metadata.barId` (suscripción creada desde panel/soporte), aplica la suscripción pagada ajena al `bar.id` del solicitante.
- **Riesgo e impacto:** Escalamiento horizontal de plan comercial (`EXPLORER` → `LEGEND`) o alteración no autorizada del estado de suscripción de terceros.
- **Severidad:** **Alta**.
- **Estado:** **Confirmado** (análisis estático de código).
- **Corrección recomendada:** Validar `SyncSubscriptionDto` (`@IsOptional() @IsString() @Matches(/^cs_[a-zA-Z0-9_]+$/) @MaxLength(128)`); exigir en `syncSubscriptionFromStripe` que `(session.metadata?.barId ?? session.client_reference_id) === bar.id` y, si `local.stripeCustomerId` está definido, `String(session.customer) === local.stripeCustomerId`; en `applyStripeSubscription`, lanzar `ForbiddenException` si `fallbackBarId` se suministra y no coincide con `stripeSub.metadata?.barId`.
- **Pruebas necesarias:** Unit tests en `bar-stripe-checkout.service.spec.ts` probando `sessionId` de otro bar (`403`), `customer` distinto (`403`), suscripción sin metadata ajena (`403`) y sincronización legítima del propio bar (`200/201`).
- **Dependencias Android/web:** Ninguna para flujos legítimos en Android `2.0.6` ni Web.
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-02` — [Vulnerabilidad Confirmada] Auto-escalamiento vertical `ADMIN` → `SUPER_ADMIN` y cambio de rol sin revocación
- **Archivo y función:** `src/modules/admin/admin.controller.ts` (`setRole`, l. 93–98); `src/modules/admin/admin.service.ts` (`setUserRole`, l. 229–231); `src/modules/auth/permissions/role-permissions.map.ts` (l. 8–15).
- **Evidencia:** `PATCH /api/v1/admin/users/:id/role` solo requiere `AuthPermission.MANAGE_USERS` (incluido en `Role.ADMIN`), usa `@Body() body: { role: Role }` sin clase DTO y actualiza directamente `prisma.user.update({ where: { id: userId }, data: { role } })` sin verificar el rol del actor ni del objetivo, ni incrementar `securityVersion`.
- **Riesgo e impacto:** Un administrador ordinario puede otorgarse `Role.SUPER_ADMIN` (`AuthPermission.ALL`), degradar a un `SUPER_ADMIN` o cambiar el rol de cuentas cuyas sesiones WS continúan activas.
- **Severidad:** **Alta**.
- **Estado:** **Confirmado** (análisis estático de código).
- **Corrección recomendada:** Crear `SetUserRoleDto` (`@IsEnum(Role)`); inyectar `@CurrentUser()` en `setRole`; exigir `actor.role === Role.SUPER_ADMIN` para asignar/modificar roles `ADMIN` o `SUPER_ADMIN` e impedir auto-modificación de rol; dentro de una transacción Prisma, incrementar `securityVersion`, revocar `refreshTokens` y emitir `accessRevocation.markRevoked` + `forceDisconnect`.
- **Pruebas necesarias:** Unit tests de autorización (`ADMIN` intentando asignar `SUPER_ADMIN` → `403`, `ADMIN` modificando a otro `ADMIN`/`SUPER_ADMIN` → `403`, payload inválido → `400`, incremento de `securityVersion` confirmado).
- **Dependencias Android/web:** Sin impacto en Android `2.0.6`; el panel administrativo web deberá contemplar que solo `SUPER_ADMIN` gestiona roles administrativos.
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-03` — [Vulnerabilidad Confirmada] Exposición de `email`, `coins` y metadatos internos en `GET /users/:id` e incumplimiento de `UserBlock`
- **Archivo y función:** `src/modules/users/users.controller.ts` (`profile`, l. 60–65); `src/modules/users/users.service.ts` (`PROFILE_SELECT` y `getProfile`, l. 24–85).
- **Evidencia:** `getProfile(id, viewer.sub)` devuelve todos los campos de `PROFILE_SELECT` (incluyendo `email`, `emailVerified`, `coins`, `loginStreakDays`, `lastLoginEpochDay`, `streakBonusTierClaimed`, `dailyChestClaimedDay`) a cualquier usuario autenticado cuando el perfil consultado es `PUBLIC` o amigo, y no consulta `this.friends.areBlocked(viewerId, userId)`.
- **Riesgo e impacto:** Fuga directa de PII (`email`) de cualquier usuario con perfil público y evasión de bloqueo entre usuarios.
- **Severidad:** **Alta**.
- **Estado:** **Confirmado** (análisis estático de código).
- **Corrección recomendada:** En `UsersService.getProfile`, cuando `viewerId !== userId`: (1) comprobar `await this.friends.areBlocked(viewerId, userId)` lanzando `NotFoundException('Usuario no encontrado')` si existe bloqueo; (2) proyectar únicamente campos públicos de perfil (`id`, `displayName`, `bio`, `avatarUrl`, `profileVisibility`, `totalXp`, `level`, `isOnline`, `createdAt`, contadores/logros públicos), omitiendo o anulando `email`, `emailVerified`, `coins` y rachas internas.
- **Pruebas necesarias:** Unit tests en `users.service.spec.ts` para consulta propia (`GET /users/me` conserva `email`/`coins`), consulta cruzada permitida (sin `email` ni `coins`) y consulta cruzada con `UserBlock` (`404`).
- **Dependencias Android/web:** **100 % compatible con Android `2.0.6`** — se verificó en `app/.../dto/ApiDtos.kt` (l. 126–151) que `UserProfileDto` define `email: String? = null`, `emailVerified: Boolean? = null` y `coins: Int? = null`.
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-04` — [Vulnerabilidad Confirmada] Evasión de Rate Limiting por falsificación de `X-Forwarded-For` (`trust proxy: true`)
- **Archivo y función:** `src/main.ts` (`bootstrap`, l. 39–41); `src/config/app.config.ts` (l. 58–61); `src/app.module.ts` (`ThrottlerModule`, l. 48–57).
- **Evidencia:** `expressApp.set('trust proxy', true)` acepta como IP cliente el extremo izquierdo de `X-Forwarded-For` sin límite de saltos de confianza. Un cliente que inyecte `X-Forwarded-For` cambiante en cada request (especialmente contra `drinkquest-api.onrender.com` o detrás de proxies que concatenan al final) obtiene un tracker distinto en `ThrottlerGuard`.
- **Riesgo e impacto:** Anulación práctica del rate limit por IP en login, registro, verificación OTP de 6 dígitos, recuperación de contraseña y leads comerciales.
- **Severidad:** **Alta**.
- **Estado:** **Confirmado** (configuración estática en `main.ts` y `app.config.ts`).
- **Corrección recomendada:** Sustituir `true` booleano por el conteo numérico exacto de saltos confiables (`TRUST_PROXY_HOPS`, p. ej. `1` o `2` según ruta Cloudflare/Render) e implementar una subclase `AppThrottlerGuard extends ThrottlerGuard` que obtenga la IP desde el salto confiable verificable y combine limitación por cuenta (`emailHash` / `userId`) en endpoints críticos de auth.
- **Pruebas necesarias:** Pruebas de integración HTTP enviando cabeceras `X-Forwarded-For` falsificadas tras un proxy simulado y verificando corte efectivo `HTTP 429`.
- **Dependencias Android/web:** Transparente para Android `2.0.6` y Web.
- **Migración o cambio de infraestructura:** Verificar en cabeceras de Render/Cloudflare el número exacto de proxies en `api.drinkquest.app` y `drinkquest-api.onrender.com` antes de fijar `TRUST_PROXY_HOPS` por defecto.

---

#### `SEC-7A-05` — [Vulnerabilidad Confirmada] Handshake WS no bloqueante, eventos WS sin revalidación y ausencia de revocación Redis en `logoutAll` / cambio de contraseña
- **Archivo y función:** `src/sockets/chat.gateway.ts` (`handleConnection` l. 46–84, `@SubscribeMessage` l. 97–169); `src/modules/auth/auth.service.ts` (`logoutAll` l. 333, `changePassword` l. 374, `resetPassword` l. 457); `src/common/auth/access-revocation.service.ts` (l. 56–113).
- **Evidencia:** (1) La validación JWT/revocación ocurre en `handleConnection` tras el `connect` inicial del socket; (2) mientras `handleConnection` resuelve promesas o tras expirar/revocarse el token sin caída TCP, los `@SubscribeMessage` solo leen `client.data.userId` sin verificar `if (!userId)` ni revalidar `isRevoked`/`securityVersion`; (3) `logoutAll`, `changePassword` y `resetPassword` llaman únicamente `realtime.disconnectUser(userId)` (proceso local) sin invocar `accessRevocation.markRevoked(userId)` ni `accessRevocation.forceDisconnect(userId)`.
- **Riesgo e impacto:** Ventana breve de conexión con token revocado, potencial ejecución de eventos WS sin sesión vigente y persistencia de sockets abiertos en otras réplicas ante escalado horizontal.
- **Severidad:** **Media-Alta**.
- **Estado:** **Confirmado** en código (ventana breve de connect confirmada en smokes `6.3.5B` y `6.3.5D.5`).
- **Corrección recomendada:** (1) Validar token, `isRevoked` y `securityVersion` en middleware `server.use(...)` en `afterInit` del gateway antes de aceptar la conexión (rechazando con `connect_error`); (2) invocar `accessRevocation.markRevoked(userId)` + `forceDisconnect(userId)` también en `logoutAll`, `changePassword`, `resetPassword` y cambio de rol; (3) añadir verificación rápida de `client.data.userId`, expiración y `isRevoked(userId)` al inicio de cada `@SubscribeMessage`.
- **Pruebas necesarias:** Unit + integración Socket.IO validando `connect_error` inmediato con token revocado, rechazo de `send_message` si la sesión fue revocada tras conectar, y emisión en `auth:force_disconnect` al ejecutar `logoutAll`/`changePassword`/`resetPassword`.
- **Dependencias Android/web:** Compatible con Android `2.0.6` (el cliente Socket.IO en Android cierra su socket al revocar/cerrar sesión y tolera `connect_error`).
- **Migración o cambio de infraestructura:** No requiere migración Prisma.

---

#### `SEC-7A-06` — [Vulnerabilidad Confirmada] 16 endpoints HTTP y 6 eventos WS eluden `ValidationPipe` por tipos inline + conversión booleana implícita
- **Archivo y función:** `src/modules/bars/bars.controller.ts` (l. 58, 69, 74); `src/modules/chat/chat.controller.ts` (l. 27, 34, 60, 84, 103); `src/modules/feed/feed.controller.ts` (l. 45, 123); `src/modules/friends/friends.controller.ts` (l. 55, 76); `src/modules/admin/admin.controller.ts` (l. 88, 96); `src/modules/magazine/magazine.controller.ts` (l. 45, 56); `src/modules/notifications/notifications.controller.ts` (l. 81); `src/sockets/chat.gateway.ts` (l. 98–165); `src/main.ts` (l. 91–98).
- **Evidencia:** Los tipos inline/interfaces compilan a `Object` en JavaScript, haciendo que `ValidationPipe` omita `whitelist` y `forbidNonWhitelisted`. En `BarsService.updateProfile` (`bars.service.ts:44-49`), cualquier tipo o tamaño en `businessName`, `description`, `logoUrl`, `bannerUrl`, etc. pasa directo a Prisma. Adicionalmente, `enableImplicitConversion: true` convierte `"false"` en `true` sobre `@IsBoolean()` sin `@Transform`.
- **Riesgo e impacto:** Persistencia de textos masivos o URLs con esquemas inseguros (`javascript:`/`http:`), errores `500` de Prisma por tipos no escalares e inconsistencia de `forbidNonWhitelisted`.
- **Severidad:** **Media-Alta**.
- **Estado:** **Confirmado** (análisis estático de código).
- **Corrección recomendada:** Crear clases DTO con `class-validator` (`@IsString()`, `@MaxLength()`, `@IsUrl({ protocols: ['https'] })`, `@IsUUID()`) para las 16 rutas HTTP y aplicar `ValidationPipe` / DTOs a `ChatGateway`; agregar helper `@ToBoolean()` explícito en DTOs booleanos. **Antes de activar cada DTO, cotejar propiedad por propiedad contra `ApiDtos.kt` de Android `2.0.6` y el frontend web.**
- **Pruebas necesarias:** Tests unitarios de cada nuevo DTO + tests de contrato con payloads exactos de Android `2.0.6` (`200/201`) y payloads con campos extra o sobredimensionados (`400`).
- **Dependencias Android/web:** **Sensible a contrato**: si Android `2.0.6` envía algún campo opcional heredado en esas rutas, debe declararse en el DTO o ignorarse controladamente para evitar falsos `400`.
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-07` — [Vulnerabilidad Confirmada] Amplificación externa hacia Brevo y exposición de metadatos en `/api/v1/health`
- **Archivo y función:** `src/common/health/health.controller.ts` (`check`, l. 25–105); `src/modules/notifications/mail.service.ts` (`verifyConnection`, l. 63–165).
- **Evidencia:** `GET /api/v1/health` tiene `@SkipThrottle()` y llama en cada petición a `this.mail.verifyConnection()` (que invoca `GET https://api.brevo.com/v3/account` y `/v3/senders` con `BREVO_API_KEY`), devolviendo públicamente `mailDetail` (con longitud exacta del secreto, validez de prefijo y remitente) y `missingEnv`.
- **Riesgo e impacto:** Agotamiento de cuota de Brevo API / DoS de sockets salientes mediante peticiones anónimas repetidas a `/health`, más filtración de detalles internos de configuración.
- **Severidad:** **Media**.
- **Estado:** **Confirmado** (en código y observado en `6.3.3H` §6).
- **Corrección recomendada:** Reducir la respuesta pública de `GET /api/v1/health` a `{ status: 'ok' | 'error', timestamp }` (o conservar `services` booleanos sin `mailDetail` ni `missingEnv`), mover el diagnóstico completo con verificación cacheada de Brevo (TTL ≥ 10 min) a un endpoint administrativo protegido (`GET /admin/system/health`), y reemplazar `@SkipThrottle()` por un límite holgado (p. ej. `60–120 req/min` por IP).
- **Pruebas necesarias:** Unit tests de `HealthController` validando ausencia de `mailDetail`/`missingEnv`, cero llamadas HTTP a Brevo en `/health` público y compatibilidad `200 OK`.
- **Dependencias Android/web:** **100 % compatible con Android `2.0.6`** (`DrinkQuestApi.health()` lee `Map<String, Any?>` solo para comprobar alcanzabilidad HTTP 200).
- **Migración o cambio de infraestructura:** Ninguna (el healthcheck de Render solo valida código HTTP `200`).

---

#### `SEC-7A-08` — [Vulnerabilidad Confirmada] Búsqueda global y ausencia de límite de intentos por código en `POST /auth/verify-email`
- **Archivo y función:** `src/modules/auth/auth.controller.ts` (`verifyEmail`, l. 106–111); `src/modules/auth/auth.service.ts` (`verifyEmail` l. 477–490, `issueEmailVerificationToken` l. 527–547).
- **Evidencia:** El código OTP es de 6 dígitos (`000000`–`999999`, TTL 15m). `POST /auth/verify-email` es público y ejecuta `findFirst({ where: { tokenHash: sha256(code), usedAt: null, expiresAt: { gt: now } } })` sin filtrar por `userId` ni invalidar el código tras múltiples intentos fallidos.
- **Riesgo e impacto:** Fuerza bruta de códigos OTP y posible colisión cruzada cuando existen múltiples códigos de 6 dígitos vigentes simultáneamente.
- **Severidad:** **Media**.
- **Estado:** **Confirmado** (análisis estático de código).
- **Corrección recomendada:** Extraer opcionalmente el usuario autenticado del header `Authorization: Bearer` si viene presente (como envía Android `2.0.6`) o aceptar `email` opcional para filtrar `where: { userId, tokenHash }`; contabilizar intentos fallidos en Redis quemando el token vigente del usuario al superar 5 fallos; reducir `@Throttle` de `20/min` a `5/15min`.
- **Pruebas necesarias:** Unit tests verificando invalidación del código al 5.º intento fallido, aislamiento por `userId` cuando hay Bearer token y funcionamiento normal con código válido.
- **Dependencias Android/web:** **Compatible con Android `2.0.6`** (`AuthInterceptor` inyecta `Authorization: Bearer` automáticamente cuando el usuario verifica desde sesión activa, manteniendo el body `{ token }`).
- **Migración o cambio de infraestructura:** No requiere migración Prisma si el contador se gestiona en Redis (o migración aditiva opcional `attempts` en `email_verification_tokens`).

---

#### `SEC-7A-09` — [Vulnerabilidad Confirmada] Persistencia de tokens FCM tras cambio/reseteo de contraseña y objetos `uploadAsset` huérfanos en R2 al eliminar cuenta
- **Archivo y función:** `src/modules/auth/auth.service.ts` (`changePassword` l. 344–392, `resetPassword` l. 426–475, `logoutAll` l. 330–334); `src/modules/users/account-deletion.service.ts` (`collectPersonalStorageKeys` l. 266–298, `wipeUserOwnedData` l. 400); `src/modules/users/bar-account-deletion.service.ts` (l. 200–248).
- **Evidencia:** (1) `changePassword` y `resetPassword` revocan sesiones pero no borran `deviceToken`, por lo que otros dispositivos conservan recepción de pushes FCM con cuerpo de mensajes de chat; (2) `wipeUserOwnedData` ejecuta `tx.uploadAsset.deleteMany({ where: { ownerUserId: userId } })` sin encolar sus `objectKey` en `StorageDeletionJob`, y `BarAccountDeletionService` no recolecta `feedPost` del titular BAR ni subidas propias del local.
- **Riesgo e impacto:** Fuga de notificaciones privadas a dispositivos revocados tras cambio de contraseña; retención indefinida de imágenes personales en Cloudflare R2 tras eliminación definitiva de cuenta.
- **Severidad:** **Media**.
- **Estado:** **Confirmado** (análisis estático de código).
- **Corrección recomendada:** (1) Mover `tx.deviceToken.deleteMany({ where: { userId } })` dentro de `bumpSecurityAndRevokeAll` (cubriendo `logoutAll`, `changePassword` y `resetPassword`); (2) consultar `tx.uploadAsset.findMany({ where: { ownerUserId: userId }, select: { objectKey: true } })` (y `feedPost` del titular BAR) antes de `wipeUserOwnedData` e incorporarlos al outbox `StorageDeletionJob`, permitiendo prefijos propios del titular sin afectar imágenes del catálogo global `drinks`.
- **Pruebas necesarias:** Unit tests en `auth.service.spec.ts`, `account-deletion.service.spec.ts` y `bar-account-deletion.service.spec.ts` comprobando borrado transaccional de `deviceToken` y encolado exhaustivo de `uploadAsset`.
- **Dependencias Android/web:** Compatible con Android `2.0.6` (tras `resetPassword` el usuario hace login nuevo y registra FCM; tras `changePassword` el FCM se refresca en el siguiente arranque/sincronización).
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-10` — [Vulnerabilidad Confirmada] CORS `localhost` en producción, secretos fallback en `config` y broadcast global de presencia WS
- **Archivo y función:** `src/common/utils/cors.util.ts` (l. 15–61); `src/config/auth.config.ts` (l. 6–14); `src/config/minio.config.ts` (l. 25–26); `src/sockets/chat.gateway.ts` (l. 77, 93).
- **Evidencia:** (1) `mergeCorsOrigins` añade siempre `http://localhost:3000/3001`, `127.0.0.1` y `10.0.2.2` con `credentials: true` en `production`; (2) `auth.config.ts` provee secretos dev hardcodeados si faltan variables en `process.env`; (3) `ChatGateway` emite `this.server.emit('presence', { userId, online })` a todos los sockets conectados en `/chat`.
- **Riesgo e impacto:** Confianza innecesaria en orígenes locales en producción; riesgo crítico ante omisión accidental de variables de entorno en un redeploy; filtración global en tiempo real de cuándo se conecta o desconecta cualquier `userId`.
- **Severidad:** **Media**.
- **Estado:** **Confirmado** (análisis estático de código).
- **Corrección recomendada:** (1) Condicionar `DEFAULT_DEV_CORS_ORIGINS` exclusivamente a `nodeEnv !== 'production'`; (2) validar en arranque (`production`) la presencia obligatoria y entropía mínima (`>= 32` chars, distintos de valores dev y distintos entre access y refresh) de `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `DATABASE_URL` y `REDIS_URL`, abortando el boot si faltan; (3) consultar amigos activos no bloqueados del usuario y emitir `presence` solo a ellos (`realtime.emitToUser`).
- **Pruebas necesarias:** Unit tests de `cors.util` (`production` rechaza `localhost:3000`), validación de fail-fast de secretos en `production`, y emisión acotada de `presence` en `chat.gateway.spec.ts`.
- **Dependencias Android/web:** Compatible con Android `2.0.6` y dominios oficiales `drinkquest.app`.
- **Migración o cambio de infraestructura:** Ninguna (en Render producción las variables ya existen y están operativas).

---

#### `SEC-7A-11` — [Vulnerabilidad Confirmada] Ausencia de `@Roles(Role.USER)` + carrera TOCTOU en `POST /qr/redeem` y permisos de carpetas en `UploadsController`
- **Archivo y función:** `src/modules/qr/qr.controller.ts` (`redeem`, l. 36–41); `src/modules/qr/qr.service.ts` (`redeem`, l. 162–229); `src/modules/uploads/uploads.controller.ts` (`direct`, l. 21–32); `src/common/guards/roles.guard.ts` (l. 22).
- **Evidencia:** (1) `POST /qr/redeem` carece de `RolesGuard` (`@Roles(Role.USER)`) y `qrSession.update` dentro de `$transaction` no filtra `status: QrSessionStatus.ACTIVE`, permitiendo doble canje concurrente por dos usuarios distintos y auto-canje por cuentas `BAR`; (2) `POST /uploads/direct` permite a `Role.USER` subir en `'drinks' | 'promotions' | 'medals'`; (3) `RolesGuard` lanza texto fijo de cuenta de negocio aunque el rol exigido sea `USER` o `ADMIN`.
- **Riesgo e impacto:** Doble redención de QR único bajo concurrencia, inflación de métricas de escaneo por cuentas `BAR` y subida a prefijos comerciales por cuentas `USER`.
- **Severidad:** **Media**.
- **Estado:** **Confirmado** (análisis estático de código).
- **Corrección recomendada:** Agregar `@UseGuards(JwtAuthGuard, RolesGuard) @Roles(Role.USER)` en `QrController.redeem`; usar `tx.qrSession.updateMany({ where: { id: session.id, status: QrSessionStatus.ACTIVE, expiresAt: { gt: now } }, data: { status: QrSessionStatus.USED, scannedById: userId, usedAt: now } })` exigiendo `count === 1`; restringir carpetas `'drinks' | 'promotions' | 'medals'` en `UploadsController` a `BAR`/`ADMIN`/`SUPER_ADMIN`; parametrizar el mensaje de `RolesGuard` según los roles requeridos.
- **Pruebas necesarias:** Unit tests de concurrencia en `qr.service.spec.ts`, rechazo `403` de `BAR` en `qr/redeem` y rechazo `403` de `USER` subiendo a `'promotions'`.
- **Dependencias Android/web:** Compatible con Android `2.0.6`.
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-12` — [Vulnerabilidad Confirmada] Sanitización incompleta de logs/errores y excepción en `GlobalExceptionFilter` sobre WebSockets
- **Archivo y función:** `src/modules/notifications/mail.service.ts` (l. 52, 205, 259, 262, 294, 300); `src/modules/auth/auth.service.ts` (l. 413, 521–524, 537); `src/common/filters/global-exception.filter.ts` (l. 20–36); `src/common/utils/error-code.util.ts` (l. 5); `src/common/logger/logger.module.ts` (l. 13–22).
- **Evidencia:** `MailService` imprime `brevoKeyPrefix` (12 chars de la API key) y direcciones de correo en claro; `AuthService.resendVerification` reenvía `err.message` al cliente; `GlobalExceptionFilter` llama `inferDomain(request.path)` sin comprobar contexto `'ws'`, lanzando `TypeError` cuando `ChatGateway` rechaza acceso a una sala; `LoggerModule` escribe archivos locales sin rotación.
- **Riesgo e impacto:** Exposición de PII y prefijo de secreto en logs; filtración de errores internos de transporte de correo; manejo roto de excepciones en WebSocket; crecimiento ilimitado de archivos de log en contenedor.
- **Severidad:** **Baja-Media**.
- **Estado:** **Confirmado** (análisis estático de código).
- **Corrección recomendada:** Suprimir `brevoKeyPrefix` y reemplazar correos en logs por `emailHash`; estandarizar mensaje seguro al usuario en `resendVerification`; detectar `host.getType() === 'ws'` en `GlobalExceptionFilter` delegando o emitiendo error WS estructurado sin invocar `switchToHttp()`; en `production`, registrar únicamente en `Console` JSON (`stdout`) o configurar `maxsize`/`maxFiles`.
- **Pruebas necesarias:** Unit tests de `GlobalExceptionFilter` en contextos `'http'` y `'ws'`, y aserciones sobre no inclusión de emails ni prefijos de API key en logs.
- **Dependencias Android/web:** Ninguna.
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-13` — [Error Funcional / Diseño de Seguridad] Permisos irrestrictos para usuarios con `emailVerified === false`
- **Archivo y función:** `src/modules/auth/strategies/jwt.strategy.ts` (l. 36–63) y controladores de escritura social/comercial (`feed`, `friends`, `chat`, `places`, `promotions`, `qr`, `bars`).
- **Evidencia:** `emailVerified` no se comprueba en ningún guard ni servicio antes de permitir acciones públicas, sociales o comerciales.
- **Riesgo e impacto:** Creación automatizada de cuentas con correos no verificados para generar spam en feed/reseñas/solicitudes de amistad, subir archivos o crear locales ficticios.
- **Severidad:** **Media**.
- **Estado:** **Confirmado** (pendiente en backlog desde `6.3.5D.6` / `6.3.5E.6`).
- **Corrección recomendada:** Implementar `EmailVerifiedGuard` (`@RequireVerifiedEmail()`) que consulte `user.emailVerified` en BD (vía `JwtStrategy` recargando `emailVerified: true` en `select`) y devuelva `403 Forbidden` (`code: 'AUTH_EMAIL_NOT_VERIFIED'`, mensaje claro en español) **únicamente en operaciones sensibles de escritura pública/social/comercial** (`POST /feed/posts`, `POST /feed/posts/:id/comments`, `POST /friends/requests`, `POST /chat/groups`, `POST /places/reviews`, `POST /promotions`, `POST /qr/sessions`, `POST /bars/subscription/checkout`), dejando abiertas lecturas, perfil propio, `daily-login`, verificación/reenvío de correo, `logout`/`logout-all` y eliminación de cuenta.
- **Pruebas necesarias:** Unit tests del guard + integración comprobando `403` antes de verificar correo y `200/201` inmediatamente después de `POST /auth/verify-email`.
- **Dependencias Android/web:** **Diseñado para preservar Android `2.0.6`**: tras `POST /auth/register`, Android entra al Home mostrando el aviso `needsEmailVerification` en Perfil y **no** interpreta `403` como revocación de sesión (solo `401` revoca sesión según `6.3.6E.8`).
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-14` — [Error Funcional] Rechazo CORS devuelve `HTTP 500` y `FeedController` omite rate limiting en escrituras
- **Archivo y función:** `src/common/utils/cors.util.ts` (`createOriginValidator`, l. 107); `src/modules/feed/feed.controller.ts` (`@SkipThrottle()`, l. 23).
- **Evidencia:** `callback(new Error(...))` produce respuestas `HTTP 500` ante cualquier origen no listado (confirmado en `6.3.3H` §4); `@SkipThrottle()` a nivel de controlador deshabilita el rate limiter en `POST /feed/posts`, comentarios, likes y shares.
- **Riesgo e impacto:** Contaminación de logs y métricas `5xx` por tráfico externo normal/bots; ausencia de freno ante inundación de publicaciones/comentarios en el feed.
- **Severidad:** **Baja-Media**.
- **Estado:** **Confirmado** (en código y en smoke RO `6.3.3H`).
- **Corrección recomendada:** Cambiar `callback(new Error(...))` por `callback(null, false)` registrando un warning acotado sin stacktrace; retirar `@SkipThrottle()` de la cabecera de `FeedController` (manteniéndolo solo en `GET` de lectura si se requiere, y aplicando `@Throttle` explícito ej. `10/min` en `POST /feed/posts` y `30/min` en comentarios).
- **Pruebas necesarias:** Test de `createOriginValidator` + preflight `OPTIONS` con origen rechazado verificando status `!= 500` y ausencia de `Access-Control-Allow-Origin`; test de throttle en `FeedController`.
- **Dependencias Android/web:** Compatible con Android `2.0.6` y Web oficial.
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-15` — [Error Funcional] Colisión global de `Idempotency-Key` sin hash de payload en Commercial Leads y ausencia de TTL en `online:{userId}`
- **Archivo y función:** `src/modules/commercial-leads/commercial-leads.service.ts` (`submitPublic`, l. 92–116); `src/sockets/chat.gateway.ts` (l. 75); `src/common/realtime/presence.service.ts`.
- **Evidencia:** `findUnique({ where: { idempotencyKey } })` acepta cualquier coincidencia previa del header `Idempotency-Key` sin comprobar que corresponda al mismo `dedupeKey`/contenido, descartando silenciosamente el segundo lead; en Redis, `sadd('online:${userId}', client.id)` no fija `EXPIRE`, dejando presencia `online` pegada si una instancia se reinicia sin ejecutar `handleDisconnect`.
- **Riesgo e impacto:** Posible pérdida silenciosa de un lead comercial si un cliente reutiliza un `Idempotency-Key` estático con datos distintos; presencia `online` inexacta tras redeploys.
- **Severidad:** **Baja-Media**.
- **Estado:** **Confirmado** (análisis estático de código; documentado en `6.3.5E.6` y `6.3.5B`).
- **Corrección recomendada:** En `CommercialLeadsService`, componer la clave almacenada combinando el header con huella del payload (`idem:${sha256(rawHeader + '|' + dedupeKey)}`) o rechazar con `409 Conflict` cuando la misma clave trae distinto payload, e instrumentar logs estructurados sin PII por rama (`created`, `idempotent_replay`, `deduped`, `honeypot`); en `ChatGateway`, aplicar `EXPIRE online:${userId} 3600` renovado en actividad/ping.
- **Pruebas necesarias:** Unit tests de `CommercialLeadsService` (mismo `Idempotency-Key` + mismo payload = idempotente; mismo `Idempotency-Key` + distinto payload = no descartado silenciosamente) y unit test de TTL en `ChatGateway`.
- **Dependencias Android/web:** Compatible con Android `2.0.6` y formulario web de `drinkquest.app`.
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-16` — [Cobertura Insuficiente] Recepción independiente del subscriber Redis (`auth:force_disconnect`) pendiente de prueba cloud aislada
- **Archivo y función:** `src/common/auth/access-revocation.service.ts` (`onModuleInit`, `forceDisconnect`, `markRevoked`).
- **Evidencia:** Validado en unit tests con mocks, pero en `6.3.3H`, `6.3.5B` (`R10 PARTIAL`), `6.3.5C.4` y `6.3.5D.6` la desconexión observada se explica por `disconnectUser` local en proceso único, sin evidencia independiente del canal pub/sub sobre Redis real.
- **Riesgo e impacto:** Cobertura empírica incompleta sobre reconexión y entrega pub/sub en Redis gestionado *(no clasificado como vulnerabilidad confirmada)*.
- **Severidad:** **Media** *(cobertura pendiente)*.
- **Estado:** **Pendiente de verificación** en entorno cloud de integración.
- **Corrección recomendada:** Agregar telemetría de suscripción exitosa y recepción de mensaje (con hash de `userId`) y ejecutar prueba aislada de dos suscriptores contra el Redis de integración.
- **Pruebas necesarias:** Prueba de integración aislada con Redis real tras verificar disponibilidad del entorno.
- **Dependencias Android/web:** Ninguna.
- **Migración o cambio de infraestructura:** Requiere entorno de integración disponible (sin tocar producción).

---

#### `SEC-7A-17` — [Cobertura Insuficiente] Ejecución física de `StorageDeletionJob` contra S3/R2 pendiente de prueba controlada
- **Archivo y función:** `src/modules/uploads/storage-deletion.service.ts` (`processPendingBatch`); `src/modules/uploads/storage.service.ts` (`deleteObject`).
- **Evidencia:** Cubierto con tests unitarios (`storage-deletion.service.spec.ts`), pero no ejercitado con objetos reales durante `6.3.5C`/`D` (`pending=0` sin archivos ficticios subidos).
- **Riesgo e impacto:** Falta de confirmación empírica de permisos `DeleteObject` y resolución de claves frente al bucket real *(no clasificado como vulnerabilidad confirmada)*.
- **Severidad:** **Media** *(cobertura pendiente)*.
- **Estado:** **Pendiente de verificación** en entorno de integración aislado.
- **Corrección recomendada:** Ejecutar ciclo controlado en integración (`upload` de imagen sintética → borrado de cuenta ficticia → procesamiento de `StorageDeletionJob` → confirmación `404` del objeto).
- **Pruebas necesarias:** Prueba de integración aislada extremo a extremo de purga de almacenamiento.
- **Dependencias Android/web:** Ninguna.
- **Migración o cambio de infraestructura:** Verificar bucket/prefijo de integración antes de ejecutar.

---

#### `SEC-7A-18` — [Cobertura Insuficiente] Pruebas HTTP in-process para `HTTP 429` y `400 forbidNonWhitelisted`
- **Archivo y función:** `src/main.ts`, `src/app.module.ts`, `test/`.
- **Evidencia:** Documentado como `PARTIAL` en `6.3.5E.5` / `6.3.5E.6`: los tests unitarios verifican metadatos y DTOs aislados, pero no levantan una instancia HTTP Nest con `ValidationPipe`, `ThrottlerGuard` y `GlobalExceptionFilter` integrados.
- **Riesgo e impacto:** Posibles regresiones en configuración global de Nest no detectadas por unit tests puros *(no clasificado como vulnerabilidad confirmada)*.
- **Severidad:** **Baja-Media** *(cobertura pendiente)*.
- **Estado:** **Pendiente de cobertura** en suite de tests automatizados.
- **Corrección recomendada:** Incorporar suite `supertest` in-process (con Prisma y Redis mockeados/aislados, cero red externa) que pruebe `400` ante propiedades extra, `429` al superar límite y preflight CORS.
- **Pruebas necesarias:** Suite e2e local offline ejecutable en `npm test` / `npm run test:e2e`.
- **Dependencias Android/web:** Ninguna.
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-19` — [Deuda Técnica] Ventana residual de `accessToken` (15m) en `POST /auth/logout` y caché de 15m en claims BAR de `/auth/me`
- **Archivo y función:** `src/modules/auth/auth.service.ts` (`logout` l. 310–328, `buildTokenPair` l. 549–588); `src/modules/auth/strategies/jwt.strategy.ts` (l. 55–62).
- **Evidencia:** `logout` revoca el refresh token pero no denylista el `accessToken` individual; `GET /auth/me` refleja los claims SaaS (`subscriptionPlan`, `promoEnabled`) firmados en el JWT hasta su renovación (aunque los endpoints operativos BAR sí leen BD en vivo).
- **Riesgo e impacto:** Ventana máxima de 15 minutos si un `accessToken` fue exfiltrado justo antes de un `logout` simple; desfase visual temporal en `/auth/me`.
- **Severidad:** **Baja-Media**.
- **Estado:** **Confirmado** (deuda técnica de diseño).
- **Corrección recomendada:** Incluir `jti` (`randomUUID()`) en el access JWT para poder revocarlo en Redis (`auth:revoked_jti:{jti}`, TTL restante `<= 900s`) durante `POST /auth/logout`, aceptar `fcmToken?: string` opcional en `LogoutDto` para limpiar ese token en servidor, y refrescar `jwtBarClaims` desde BD en `GET /auth/me`.
- **Pruebas necesarias:** Unit tests de `logout` con `jti` revocado y retrocompatibilidad con body `{ refreshToken }`.
- **Dependencias Android/web:** 100 % retrocompatible con Android `2.0.6`.
- **Migración o cambio de infraestructura:** No requiere.

---

#### `SEC-7A-20` — [Deuda Técnica] `Throttler` en memoria local, chequeo TLS de `REDIS_URL` externo y topes de promociones por plan
- **Archivo y función:** `src/app.module.ts` (l. 48–57); `src/common/redis/redis-url.util.ts` (l. 87–148); `src/modules/subscriptions/subscription-plan.util.ts` (l. 47–70).
- **Evidencia:** `ThrottlerModule` guarda contadores en RAM del proceso; `redis-url.util.ts` no advierte si en `production` se usa `redis://` sin TLS hacia un host externo; `activePromotionLimitForPlan` fija `3` para `EXPLORER` (coherente con `promoEnabled = true`) pero `null` (ilimitado) para `INTERMEDIATE` y `LEGEND`.
- **Riesgo e impacto:** Contadores de rate limit no compartidos si se escala a múltiples réplicas; ausencia de tope superior anti-abuso en cantidad de promociones activas de planes superiores.
- **Severidad:** **Baja**.
- **Estado:** **Confirmado** en código (con confirmación de criterio de negocio sobre cupos de promociones).
- **Corrección recomendada:** Definir topes razonables para Mixologist y Legend (p. ej. `15` y `50` promociones activas simultáneas) y documentar oficialmente `promoEnabled` en `EXPLORER`; emitir warning en arranque productivo si `REDIS_URL` usa `redis://` fuera de red privada e incluir `REDIS_URL` en la validación de variables requeridas; planificar `@socket.io/redis-adapter` + storage Redis de `Throttler` previo a cualquier escalado multi-instancia.
- **Pruebas necesarias:** Unit tests en `subscription-plan.util.spec.ts` y `redis-url.util.spec.ts`.
- **Dependencias Android/web:** Ninguna.
- **Migración o cambio de infraestructura:** Ninguna en topología actual de instancia única.

---

## 4. Plan Recomendado de Corrección (`6.3.7B` en adelante)

El plan agrupa los cambios por prioridad de riesgo (**sesiones/acceso no autorizado → exposición/privacidad → anti-abuso/validación DTO → verificación aislada**), garantizando **cero rupturas de contrato con Android `2.0.6` (`versionCode 16`)** y evitando migraciones destructivas.

### Subfase `6.3.7B` — Seguridad de Sesiones, Control de Acceso Crítico y Pagos
- **Objetivo:** Cerrar todas las vías de escalamiento de privilegios, apropiación de suscripciones, persistencia de sesiones WebSocket revocadas y carreras en redención QR / OTP.
- **Hallazgos incluidos:** `SEC-7A-01`, `SEC-7A-02`, `SEC-7A-05`, `SEC-7A-08`, `SEC-7A-11`, `SEC-7A-19` (denylist `jti` opcional en `logout`).
- **Acciones clave:**
  1. Validar propiedad estricta de `sessionId` / `stripeCustomerId` / `metadata.barId` en `BarStripeCheckoutService` y `StripeSubscriptionSyncService`.
  2. Blindar `PATCH /admin/users/:id/role` con `SetUserRoleDto`, restricción a `SUPER_ADMIN` para roles administrativos y revocación completa (`securityVersion++` + `forceDisconnect`) al cambiar rol.
  3. Mover autenticación WS a middleware `server.use(...)` en `ChatGateway`, revalidar estado en `@SubscribeMessage` y conectar `logoutAll`, `changePassword` y `resetPassword` a `accessRevocation.markRevoked` + `forceDisconnect`.
  4. Acotar `POST /auth/verify-email` por usuario autenticado (si trae Bearer) y quemar código OTP al 5.º fallo en Redis.
  5. Añadir `@Roles(Role.USER)` y reclamo transaccional atómico (`updateMany` con `status: ACTIVE`) en `POST /qr/redeem`, restringir carpetas comerciales en `UploadsController` y corregir mensaje de `RolesGuard`.
- **Impacto en Android `2.0.6`:** **Nulo** (100 % retrocompatible).
- **Migración BD:** **Ninguna**.

### Subfase `6.3.7C` — Privacidad, Protección de PII, Metadatos y Purga Completa
- **Objetivo:** Eliminar fugas de PII entre usuarios, exposición de metadatos en `/health` y logs, notificaciones push post-compromiso y archivos huérfanos en R2.
- **Hallazgos incluidos:** `SEC-7A-03`, `SEC-7A-07`, `SEC-7A-09`, `SEC-7A-10`, `SEC-7A-12`.
- **Acciones clave:**
  1. Redactar `email`, `emailVerified`, `coins` y rachas internas en `GET /users/:id` cuando `viewerId !== userId` y aplicar bloqueo `UserBlock` (`404`).
  2. Simplificar `/api/v1/health` público eliminando `mailDetail`, `missingEnv` y llamadas en vivo a Brevo por request, aplicando `@Throttle` moderado.
  3. Purgar `deviceToken` dentro de la transacción de `changePassword`, `resetPassword` y `logoutAll`; recolectar todos los `uploadAsset` del titular (y posts/medios propios en baja `BAR`) hacia `StorageDeletionJob` antes de borrar filas en BD.
  4. Excluir `DEFAULT_DEV_CORS_ORIGINS` en `production`, exigir fail-fast de secretos reales en `production` y acotar eventos `presence` WS solo a amigos no bloqueados.
  5. Eliminar `brevoKeyPrefix` y correos en claro de logs, sanitizar errores en `resendVerification` y soportar contexto `'ws'` en `GlobalExceptionFilter`.
- **Impacto en Android `2.0.6`:** **Nulo** (`UserProfileDto` usa campos nullables y `health()` consume `Map<String, Any?>`).
- **Migración BD:** **Ninguna**.

### Subfase `6.3.7D` — Rate Limiting / Proxy, CORS, Validación DTO, Email Verificado e Idempotencia
- **Objetivo:** Endurecer la capa perimetral anti-abuso y completar la validación estricta de entrada sin afectar clientes legítimos.
- **Hallazgos incluidos:** `SEC-7A-04`, `SEC-7A-06`, `SEC-7A-13`, `SEC-7A-14`, `SEC-7A-15`, `SEC-7A-20`.
- **Acciones clave:**
  1. Configurar `trust proxy` numérico exacto (`TRUST_PROXY_HOPS`) y tracker confiable en `AppThrottlerGuard` + rate limit por cuenta en auth.
  2. Sustituir los 16 `@Body()` inline y payloads WS por clases DTO `class-validator` previamente verificadas campo por campo contra `ApiDtos.kt` (Android `2.0.6`) y Web, corrigiendo conversiones `@IsBoolean()`.
  3. Aplicar `EmailVerifiedGuard` (`403`) exclusivamente a escrituras sensibles sociales/comerciales (preservando login, home, perfil, verificación y baja de cuenta en Android `2.0.6`).
  4. Responder `callback(null, false)` sin `HTTP 500` en rechazos CORS y activar `@Throttle` en escrituras de `FeedController`.
  5. Vincular `Idempotency-Key` al hash del payload + telemetría en Commercial Leads, añadir TTL a `online:{userId}` en Redis y fijar topes superiores de promociones activas por plan.
- **Impacto en Android `2.0.6`:** **Mínimo y controlado** (`403` informativo únicamente si una cuenta no verificada intenta publicar/chatear/crear promociones; sin afectar sesión ni navegación).
- **Migración BD:** **Ninguna**.

### Subfase `6.3.7E` — Suite E2E In-Process y Validación Aislada en Infraestructura Cloud de Integración
- **Objetivo:** Cerrar las brechas de cobertura empírica (`SEC-7A-16`, `SEC-7A-17`, `SEC-7A-18`) sin tocar producción.
- **Precondición obligatoria:** Verificar primero la disponibilidad, estado y aislamiento de la infraestructura cloud de integración existente (`drinkquest_integration_test` / Redis / bucket o prefijo de pruebas) antes de cualquier conexión.
- **Acciones clave:**
  1. Ejecutar suite Jest completa + nueva suite HTTP/WS in-process (`400 forbidNonWhitelisted`, `429 rate limit`, CORS rechazo sin `500`, WS rechazo en handshake y revalidación).
  2. En integración aislada (una vez confirmada su disponibilidad): validar recepción independiente del subscriber Redis `auth:force_disconnect` y borrado físico `StorageDeletionJob` con objeto sintético.

### Subfase `6.3.7F` — Cierre Pre-Release Backend, Despliegue Controlado y Smoke No Destructivo
- **Objetivo:** Consolidar auditoría pre-release, respaldar estado, desplegar en Render bajo autorización explícita y ejecutar smoke de solo lectura / regresión controlada verificando compatibilidad total con Android `2.0.6/16` y Web `drinkquest.app`.

---

## 5. Verificación de Restricciones de la Fase 6.3.7A

| Restricción | Cumplimiento |
|---|---|
| Solo auditoría estática y revisión documental | **CUMPLIDO** |
| Sin modificar código funcional, dependencias, variables, migraciones ni infraestructura | **CUMPLIDO** (`git diff` en `backend/src`, `prisma`, `package.json` = vacío) |
| Sin conexiones ni operaciones contra bases de datos (integración ni producción) | **CUMPLIDO** |
| Sin pruebas contra producción, sin crear/eliminar cuentas, sin `logout-all` | **CUMPLIDO** |
| Sin iniciar backend local | **CUMPLIDO** |
| Sin modificar Android (`eb6bfdd`) ni Web | **CUMPLIDO** |
| Sin `commit`, `merge`, `push` ni `deploy` | **CUMPLIDO** |
