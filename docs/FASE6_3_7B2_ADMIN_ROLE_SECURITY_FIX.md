# FASE 6.3.7B.2 — Seguridad de Roles Administrativos (`SEC-7A-02`)

**Fecha:** 2026-12-07  
**Alcance autorizado:** exclusivamente `SEC-7A-02` (falta de control jerárquico, validación de DTO e invalidación de sesiones en `PATCH /api/v1/admin/users/:id/role`).  
**Baseline de rama:** `feature/backend-security-hardening` @ `ec62849401d44cb98d8e7aeac73294b46149ff7d` (`main` intacta en `01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38`).  
**Auditoría de origen:** `docs/FASE6_3_7A_BACKEND_SECURITY_AUDIT.md` (`SEC-7A-02`).  
**Estado:** **IMPLEMENTADO, VALIDADO Y REVISADO (`6.3.7B.2.1`)** — commit local `fix(security): enforce administrative role hierarchy and session revocation` sobre `ec62849`. Merge, push y deploy **no autorizados**.

---

## 1. Respaldo previo (fuera del repositorio)

| Elemento | Valor |
|---|---|
| Ruta | `%LOCALAPPDATA%\DrinkQuest\backups\fase6-3-7b2-backend-20261207-105244\` |
| `backend-tree\` | Copia completa del árbol de trabajo (`768` archivos, incluye actas y tools no rastreados). Excluye `node_modules`, `dist`, `logs`, `coverage`, `.git`, `.env`, `.env.*` |
| `backend-all-refs.bundle` | `git bundle create --all` (todas las ramas, incluida `main` y `feature/backend-security-hardening` @ `ec62849`). `git bundle verify` → **OK**. SHA-256 `9ACE78FDA1BDAC2B46E027E8C8F1413F6617CA37441940D4AA6B9B44DFB51577` |
| `MANIFEST.txt` | Registro de rama, `HEAD` previo (`ec62849`), `main` (`01f49e0`) y hashes SHA-256 baseline de los archivos auditados |

SHA-256 baseline de los archivos rastreados modificados en `6.3.7B.2`:

| Archivo | SHA-256 previo |
|---|---|
| `src/modules/admin/admin.controller.ts` | `769EBB11DFEF9D498C805E0FBD16C5B0F6B51891269C0455B9A191DEE05C3EE1` |
| `src/modules/admin/admin.service.ts` | `47E392DB6090B46B75535A4D25EC76BFEDC825DDA0F7D3D9D5CF5551CA6ABD34` |

---

## 2. Auditoría de `Roles`, `AuthPermission`, Guards, `AdminController`, `AdminService.setUserRole` y caminos alternativos

### 2.1 Modelo RBAC auditado

| Rol (`Role`) | Rango jerárquico | Permisos efectivos (`ROLE_PERMISSIONS`) | Alcance operativo |
|---|---|---|---|
| `USER` | `10` | `[]` | Cliente final móvil |
| `BAR` | `10` (comercial) | `manage_bar`, `manage_promotions` | Titular de establecimiento comercial (`Bar.ownerUserId @unique`) |
| `ADMIN` | `50` | `manage_users`, `manage_bars`, `manage_promotions`, `moderate_content`, `manage_subscriptions`, `view_analytics` | Operación y moderación diaria; **no** posee `manage_system` ni `*` |
| `SUPER_ADMIN` | `100` | `*` (`AuthPermission.ALL`) | Raíz de confianza y gobierno de cuentas administrativas |

- **`JwtStrategy.validate` (`jwt.strategy.ts`):** Verifica firma `HS256`, consulta `accessRevocation.isRevoked(sub)`, exige `payload.sv` entero `>= 0`, comprueba en PostgreSQL `deletedAt: null` y `user.securityVersion === payload.sv`, y **rehidrata `role` y `permissions` desde la base de datos** (no confía en el claim `role` del JWT).
- **`PermissionsGuard` (`permissions.guard.ts`):** Comprueba `hasAllPermissions(user, required)` y lanza `AuthForbiddenException` (`403`) cuando falta algún permiso requerido.
- **Brechas confirmadas en `AdminController.setRole` / `AdminService.setUserRole` antes de la corrección:**
  1. `PATCH /api/v1/admin/users/:id/role` solo exigía `AuthPermission.MANAGE_USERS` (presente en `Role.ADMIN`), sin distinguir privilegio entre `ADMIN` y `SUPER_ADMIN`.
  2. Usaba `@Body() body: { role: Role }` (tipo inline TypeScript compilado a `Object`), eludiendo `@IsEnum(Role)`, `whitelist` y `forbidNonWhitelisted`, y no validaba `:id` con `ParseUUIDPipe`.
  3. No inyectaba `@CurrentUser()` ni verificaba el actor en `AdminService.setUserRole`, permitiendo autoescalamiento (`ADMIN → SUPER_ADMIN`), modificación de otros `ADMIN`/`SUPER_ADMIN` y degradación del último `SUPER_ADMIN`.
  4. Convertía `USER ↔ BAR` sin comprobar la existencia de `Bar` activo/suscripción ni bloqueos por relación comercial vigente (`Bar.ownerUserId` o `BarDeletionAssistanceRequest`), pudiendo dejar establecimientos activos o con cobro Stripe huérfanos o permitir evasión de `BarAccountDeletionService` vía `POST /users/me/delete`.
  5. Ejecutaba `prisma.user.update({ where: { id: userId }, data: { role } })` sin `select` (exponiendo accidentalmente `passwordHash` en la respuesta JSON), sin filtrar `deletedAt: null`, sin incrementar `securityVersion`, sin revocar `refreshTokens` y sin desconectar WebSockets activos.

### 2.2 Revisión exhaustiva de todos los caminos alternativos de modificación de `User.role`

Se inspeccionaron todas las ocurrencias de `user.create`, `user.update`, `user.upsert`, `user.updateMany`, `$executeRaw` y referencias a `Role` en `src/` y `prisma/`:

| Camino | Archivo | Resultado de auditoría |
|---|---|---|
| `PATCH /api/v1/admin/users/:id/role` | `src/modules/admin/admin.controller.ts`, `admin.service.ts` | **Único endpoint HTTP que modifica `User.role`.** Endurecido en esta subfase (`6.3.7B.2`). |
| `POST /api/v1/auth/register` | `src/modules/auth/dto/register.dto.ts`, `auth-register-age.logic.ts`, `auth.service.ts` | **Seguro:** `PUBLIC_REGISTER_ROLES = ['USER', 'BAR']` validado tanto en `RegisterDto` (`@IsIn`) como en `resolvePublicRegisterRole`. Nunca permite `ADMIN` ni `SUPER_ADMIN`. Si `role === BAR`, crea `Bar` + `BarSubscription` en la misma transacción. |
| `PATCH /api/v1/users/me` y resto de mutaciones `User` | `users.service.ts`, `auth.service.ts`, `drinks.service.ts`, `qr.service.ts`, `missions.service.ts`, `place-visits.service.ts`, `promotion-activation.service.ts` | **Seguros:** construyen parches explícitos sobre campos de perfil/gamificación/credenciales; ninguno acepta ni muta `role`. |
| `POST /api/v1/users/me/delete` | `account-deletion.service.ts`, `bar-account-deletion.service.ts` | **Seguro:** rechaza `ADMIN` y `SUPER_ADMIN` (`403`) y separa estrictamente los flujos `USER` y `BAR`. |
| `AdminService.softDeleteUser` → `AccountDeletionService.adminDeactivateUser` | `admin.service.ts:460`, `account-deletion.service.ts:203` | No expuesto en ningún controlador HTTP actual. No muta `role` (aplica `deletedAt` + revocación). Se anota como observación defensiva para futuras rutas administrativas de desactivación. |
| Scripts CLI / Seed (`prisma/seed.ts`, `ensure-admin-access.ts`, `reset-admin-password.ts`, `seed-smoke.ts`) | `prisma/*.ts` | No accesibles por HTTP (requieren ejecución local/consola con `DATABASE_URL`). `seed.ts` solo crea o eleva `SEED_ADMIN_EMAIL` si estaba en `USER`/`BAR` sin degradar cuentas existentes. |

---

## 3. Política Explícita y Matriz de Transiciones Permitidas

### 3.1 Reglas de gobierno e invariantes

1. **Validación de entrada (`400 Bad Request`):**
   - `:id` validado con `ParseUUIDPipe` en controlador y `isUuidString` en servicio.
   - Body validado con `SetUserRoleDto` (`@Transform` anti-coerción no escalar + `@IsEnum(Role)`) bajo `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`, rechazando roles fuera del enum y cualquier propiedad adicional.
2. **Autorización viva en servicio (`403 Forbidden`):**
   - `AdminService.setUserRole(actorUserId, userId, role)` recarga al actor desde PostgreSQL (`deletedAt: null`) dentro de la transacción bloqueada, exigiendo `actor.role ∈ { ADMIN, SUPER_ADMIN }` sin depender únicamente de `PermissionsGuard` ni del claim del JWT.
3. **Prohibición de autoescalamiento y cambios propios (`403 Forbidden`):**
   - Si `actorId === targetId`, se rechaza antes de abrir transacción (`self_role_change_forbidden`), impidiendo autoescalamiento (`ADMIN → SUPER_ADMIN`) y autodegradación (`SUPER_ADMIN → ADMIN/USER`).
4. **Jerarquía estricta de `ADMIN` (`403 Forbidden`):**
   - `ADMIN` no puede modificar cuentas con `rank >= rank(ADMIN)` (`ADMIN` o `SUPER_ADMIN`).
   - `ADMIN` no puede asignar `SUPER_ADMIN` ni `ADMIN` (solo `SUPER_ADMIN` delega o revoca privilegios administrativos).
5. **Protección del último `SUPER_ADMIN` activo (`409 Conflict`):**
   - Para degradar un `SUPER_ADMIN` (`target.role === SUPER_ADMIN && newRole !== SUPER_ADMIN`), debe existir al menos otro `SUPER_ADMIN` activo (`deletedAt: null, id !== target.id`) tanto antes como después de la actualización dentro de la transacción.
6. **Invariantes comerciales `USER` / `BAR` / `ADMIN` (`409 Conflict`):**
   - **`I_TO_BAR` (`target.role !== BAR` → `newRole === BAR`):** exige que el usuario objetivo ya posea un `Bar` activo (`ownerUserId = target.id, deletedAt: null, isActive: true`) con `BarSubscription` existente y `status !== CANCELED`. De lo contrario se rechaza con `409`.
   - **`I_FROM_BAR` (`target.role !== newRole` y `newRole !== BAR`):** exige que el usuario objetivo **no** tenga ningún `Bar` vinculado (`where: { ownerUserId: target.id }`) ni ninguna solicitud `BarDeletionAssistanceRequest` en estado `OPEN` o `IN_REVIEW`. Mientras exista vínculo comercial, se rechaza con `409` incluso para `SUPER_ADMIN`.

### 3.2 Matriz completa de transiciones (`PATCH /api/v1/admin/users/:id/role`)

> **Nota común a toda la matriz:** Si `actor.id === target.id` → **`403 Forbidden`** siempre. Si `actor.role ∈ { USER, BAR }` → **`403 Forbidden`** siempre (en guard y servicio). Si `target` no existe o tiene `deletedAt !== null` → **`404 Not Found`**.

#### A) Actor = `ADMIN` (`actor.id !== target.id`)

| Rol actual (`target.role`) \ Rol solicitado (`newRole`) | `USER` | `BAR` | `ADMIN` | `SUPER_ADMIN` |
|---|---|---|---|---|
| **`USER`** | `200` No-op *(0 escrituras)* | Condicional `I_TO_BAR` (`200` si tiene `Bar` activo + suscripción vigente; **`409`** si no) | **`403 Forbidden`** | **`403 Forbidden`** |
| **`BAR`** | Condicional `I_FROM_BAR` (`200` solo si `BAR` huérfano sin `Bar` ni baja abierta; **`409`** si tiene local vinculado) | `200` No-op *(0 escrituras)* | **`403 Forbidden`** | **`403 Forbidden`** |
| **`ADMIN`** | **`403 Forbidden`** | **`403 Forbidden`** | **`403 Forbidden`** | **`403 Forbidden`** |
| **`SUPER_ADMIN`** | **`403 Forbidden`** | **`403 Forbidden`** | **`403 Forbidden`** | **`403 Forbidden`** |

#### B) Actor = `SUPER_ADMIN` (`actor.id !== target.id`)

| Rol actual (`target.role`) \ Rol solicitado (`newRole`) | `USER` | `BAR` | `ADMIN` | `SUPER_ADMIN` |
|---|---|---|---|---|
| **`USER`** | `200` No-op *(0 escrituras)* | Condicional `I_TO_BAR` (`200` / **`409`**) | **`200` Permitido** *(si `I_FROM_BAR` limpio)* | **`200` Permitido** *(si `I_FROM_BAR` limpio)* |
| **`BAR`** | Condicional `I_FROM_BAR` (`200` si huérfano / **`409`** si tiene `Bar` o baja abierta) | `200` No-op *(0 escrituras)* | Condicional `I_FROM_BAR` (`200` si huérfano / **`409`** si tiene `Bar`) | Condicional `I_FROM_BAR` (`200` si huérfano / **`409`** si tiene `Bar`) |
| **`ADMIN`** | **`200` Permitido** *(si `I_FROM_BAR` limpio)* | Condicional `I_TO_BAR` (`200` / **`409`**) | `200` No-op *(0 escrituras)* | **`200` Permitido** *(si `I_FROM_BAR` limpio)* |
| **`SUPER_ADMIN`** | Condicional `I_LAST_SA` + `I_FROM_BAR` (`200` si queda ≥1 `SUPER_ADMIN` activo / **`409`** si es el último) | Condicional `I_LAST_SA` + `I_TO_BAR` (`200` / **`409`**) | Condicional `I_LAST_SA` + `I_FROM_BAR` (`200` si queda ≥1 `SUPER_ADMIN` activo / **`409`** si es el último) | `200` No-op *(0 escrituras)* |

### 3.3 Transaccionalidad, concurrencia, revocación y auditoría

- **Protección frente a concurrencia:**
  1. **Lock pesimista transaccional sin ciclos (libre de deadlocks):** Al entrar en `prisma.$transaction`, se adquiere siempre primero `pg_advisory_xact_lock(ROLE_GOVERNANCE_ADVISORY_LOCK_KEY)` y luego `pg_advisory_xact_lock(userAccountAdvisoryLockKey(targetId))` (compartiendo espacio de clave `account-delete:${userId}` con `AccountDeletionService` / `BarAccountDeletionService`). Serializa tanto degradaciones cruzadas simultáneas entre dos `SUPER_ADMIN` como bajas concurrentes del usuario objetivo.
  2. **CAS optimista (`updateMany`):** Actualiza condicionalmente verificando `{ id: target.id, deletedAt: null, role: target.role, securityVersion: target.securityVersion }`. Si `count !== 1`, aborta con `409 Conflict` sin revocar tokens parcialmente.
  3. **Post-verificación transaccional:** Si el objetivo era `SUPER_ADMIN`, comprueba `count({ role: SUPER_ADMIN, deletedAt: null }) >= 1` antes del `COMMIT`.
- **Revocación de sesiones e invalidación de credenciales (ante cambio efectivo):**
  - En la misma transacción PostgreSQL: actualiza `role`, incrementa `securityVersion: { increment: 1 }` y marca `revokedAt = now` en todos los `refresh_tokens` activos del objetivo.
  - Tras el `COMMIT`: invoca `realtime.disconnectUser(targetId)` y `accessRevocation.forceDisconnect(targetId)` (pub/sub `auth:force_disconnect` best-effort). Deliberadamente **no** invoca `accessRevocation.markRevoked(targetId)` porque la denylist actual por `userId` (`TTL 20m`) bloquearía también nuevos tokens emitidos tras un re-login legítimo; los access tokens previos (`sv` antiguo) quedan invalidados inmediatamente en `JwtStrategy.validate` y en `ChatGateway.handleConnection`.
- **Proyección segura y auditoría sin PII:**
  - `ADMIN_USER_ROLE_SELECT` devuelve `{ id, email, displayName, role, securityVersion, createdAt, updatedAt }`, eliminando la exposición accidental de `passwordHash` que existía en el `user.update` previo sin `select`.
  - Se registran eventos JSON estructurados (`admin_user_role_changed`, `admin_user_role_unchanged`, `admin_user_role_rejected`, `security_version_increment`) empleando únicamente huellas irreversibles `sha256(id).slice(0, 12)` (`actorIdHash`, `targetIdHash`), sin emails, nombres, hashes de contraseña, tokens ni UUIDs en claro.

---

## 4. Archivos modificados y creados

### Código de producción

| Archivo | Tipo | Descripción |
|---|---|---|
| `src/modules/admin/dto/set-user-role.dto.ts` | **Nuevo** | `SetUserRoleDto` con `@Transform` anti-coerción de tipos no escalares y `@IsEnum(Role)` |
| `src/modules/admin/admin-role-policy.util.ts` | **Nuevo** | Jerarquía `ROLE_PRIVILEGE_RANK`, verificación explícita `MANAGE_USERS` (`hasPermission`), `assertRoleHierarchyPolicy`, `assertRoleTransitionInvariants`, sanitizador `toAdminUserRoleResponse`, `AdminRolePolicyError`, huellas `auditEntityFingerprint` y claves deterministas `pg_advisory_xact_lock` |
| `src/modules/admin/admin.controller.ts` | Modificado | Inyección de `@CurrentUser()`, `@Param('id', ParseUUIDPipe)` y `@Body() body: SetUserRoleDto` en `PATCH /admin/users/:id/role` |
| `src/modules/admin/admin.service.ts` | Modificado | Reescritura segura de `setUserRole(actorUserId, userId, role)` y endurecimiento de `softDeleteUser` con validación viva en servicio, locks transaccionales canónicos, invariantes `SUPER_ADMIN` y `BAR`, CAS, incremento de `securityVersion`, revocación de `refreshTokens`, desconexión WS resiliente post-commit, sanitización de respuesta y auditoría sin PII |

### Pruebas automatizadas

| Archivo | Tipo | Cobertura |
|---|---|---|
| `src/modules/admin/admin-role-security.mock.ts` | **Nuevo** | Mock transaccional en memoria con cola asíncrona de `pg_advisory_xact_lock`, rollback completo ante error y espías `expectZeroDataWrites` (excluido de `tsconfig.build.json` vía `**/*.mock.ts`) |
| `src/modules/admin/dto/set-user-role.dto.spec.ts` | **Nuevo** | `17` pruebas: `ValidationPipe` (`whitelist` + `forbidNonWhitelisted` + `enableImplicitConversion`) sobre roles válidos, inválidos, tipos no escalares (`["ADMIN"]`, números, booleanos, objetos), propiedades extra y `ParseUUIDPipe` |
| `src/modules/admin/admin-role-policy.util.spec.ts` | **Nuevo** | `22` pruebas: matriz exhaustiva por rol de actor (`USER`, `BAR`, `ADMIN`, `SUPER_ADMIN`), permiso efectivo `MANAGE_USERS`, prohibición propia, último `SUPER_ADMIN`, invariantes `I_TO_BAR` / `I_FROM_BAR`, `toAdminUserRoleResponse` y paridad de claves `pg_advisory_xact_lock` |
| `src/modules/admin/admin-role-security.spec.ts` | **Nuevo** | `25` pruebas: controlador + guard + servicio, autoescalamiento, `ADMIN` contra otros admins, `SUPER_ADMIN` autorizado, último `SUPER_ADMIN`, protección en `softDeleteUser`, carreras `SA_1 ↔ SA_2`, `setUserRole ↔ delete` (ambos órdenes) y `setUserRole ↔ refresh`, conflicto CAS, rollback transaccional, resiliencia ante fallos Redis/WS post-commit, idempotencia completa, invalidación real en `JwtStrategy` y `AuthService.refresh` y ausencia de PII/`passwordHash` |

---

## 5. Resultados Exactos de Pruebas y Compilación

| Verificación | Comando | Resultado |
|---|---|---|
| Focalizada `admin` | `npx jest src/modules/admin --runInBand` | **4/4 suites PASS — 67/67 pruebas PASS** (`64` nuevas de `SEC-7A-02` + `3` existentes de `growthAnalytics`) |
| Regresión Stripe (`SEC-7A-01`) | `npx jest src/modules/payments --runInBand` | **5/5 suites PASS — 75/75 pruebas PASS** |
| Suite completa backend | `npx jest --runInBand` | **74 suites PASS**, 2 FAIL preexistentes (`SEC-7A-23`), 1 omitida (`77` total) — **601 PASS**, **13 FAIL preexistentes** (`bar-missions`), **11 omitidas** (`625` total). Baseline de entrada: `537 PASS / 13 FAIL / 11 omitidas` (`+64 PASS`, `0` regresiones) |
| TypeScript completo | `npx tsc --noEmit` | **Exit code `0`** (0 errores) |
| TypeScript build (`dist`) | `npx tsc -p tsconfig.build.json --noEmit` | **Exit code `0`** (0 errores; `*.mock.ts` y `*spec.ts` excluidos del artefacto) |

---

## 6. Migraciones, Compatibilidad Android / Web y Limitaciones

### 6.1 Migraciones de base de datos
- **No requiere migraciones Prisma ni cambios de esquema.** Reutiliza las columnas e índices existentes (`users.role`, `users.security_version`, `users.deleted_at`, `refresh_tokens.revoked_at`, `bars.owner_user_id`, `bar_subscriptions.status`, `bar_deletion_assistance_requests.status`) y `pg_advisory_xact_lock` nativo de PostgreSQL. `prisma/schema.prisma` permanece intacto.

### 6.2 Compatibilidad con Android `2.0.6` (`versionCode 16`) y Web
- **Android `2.0.6` (`DrinkQuestApi.kt:801`, `ApiAdminRepository.kt:271`, `AdminMainScreen.kt:590`):**
  - El cliente móvil envía `PATCH /api/v1/admin/users/{id}/role` con `SetUserRoleRequest(role = role.uppercase())` (`{ "role": "USER" | "BAR" | "ADMIN" }`, sin propiedades adicionales) y deserializa `Map<String, Any?>` descartando el cuerpo. **100 % compatible en contrato HTTP/JSON.**
  - Comportamiento esperado por política de seguridad: si en Android o Web inicia sesión un `ADMIN` ordinario (no `SUPER_ADMIN`) e intenta asignar `ADMIN` o modificar otro administrador, o intenta convertir `USER ↔ BAR` con vínculo comercial incompatible, recibirá respuesta controlada `403` / `409` con mensaje explícito en español manejado por `safeApi` / `userMessage()`. Solo `SUPER_ADMIN` puede gestionar asignaciones administrativas.
- **Web (`drinkquest.app` / panel administrativo):**
  - Contrato de request `{ "role": "<Role>" }` y respuesta `{ id, email, displayName, role, securityVersion, createdAt, updatedAt }` compatibles con `GET /admin/users`, sin filtrar `passwordHash`.

### 6.3 Limitaciones conocidas y pendientes registrados

1. **Hallazgo asociado corregido junto a `SEC-7A-02` — Exposición previa de `passwordHash` en `AdminService.setUserRole`:**
   - **Descripción:** En el baseline `01f49e0`, `AdminService.setUserRole` ejecutaba `this.prisma.user.update({ where: { id: userId }, data: { role } })` sin cláusula `select`, devolviendo todas las columnas escalares del modelo `User` en el cuerpo HTTP `200`, incluido `passwordHash` (hash bcrypt).
   - **Estado:** **Corregido en `6.3.7B.2` / `6.3.7B.2.1`** mediante doble barrera: proyección `ADMIN_USER_ROLE_SELECT` en Prisma y sanitizador explícito `toAdminUserRoleResponse(...)` aplicado tanto en cambios efectivos (`changed: true`) como en llamadas idempotentes (`changed: false`), cubierto con pruebas dedicadas.
2. **Pendiente `6.3.7E` — Validación empírica real de `pg_advisory_xact_lock` y concurrencia multi-conexión en PostgreSQL:**
   - **Distinción metodológica de evidencia:** Las pruebas automatizadas ejecutadas en `6.3.7B.2` y `6.3.7B.2.1` emplean un **mock transaccional determinista en memoria** (`admin-role-security.mock.ts`) con colas asíncronas por clave y rollback de copia de trabajo. Esto demuestra la lógica algorítmica del servicio, el orden de adquisición de claves y el CAS optimista, pero **no sustituye** el motor de bloqueos reales ni el aislamiento `READ COMMITTED` de PostgreSQL.
   - **Acción pendiente para `6.3.7E`:** Ejecutar pruebas de integración concurrentes contra una instancia PostgreSQL de pruebas aislada verificando bloqueo físico `pg_advisory_xact_lock`, ausencia de deadlocks y serialización real en `setUserRole ↔ setUserRole`, `setUserRole ↔ deleteOwnAccount` y `setUserRole ↔ refresh`.
3. **Revocación distribuida completa en WebSockets y ventana sub-milisegundo en `AuthService.refresh` (`6.3.7B.3` / `SEC-7A-05`):**
   - La revalidación por evento `@SubscribeMessage` en `ChatGateway` y la revocación distribuida multi-réplica permanecen programadas para `6.3.7B.3`.
   - Asimismo, en `AuthModule` (`auth.service.ts`, fuera del alcance de `SEC-7A-02`), si `AuthService.refresh` reclama el `refreshToken` activo un instante antes de que `setUserRole` (o `logoutAll` / `changePassword`) ejecute `refreshToken.updateMany`, el `accessToken` emitido nace con `sv` obsoleto (rechazado `401` por `JwtStrategy`, que además recarga `role` desde BD, por lo que **no existe retención ni escalamiento de privilegios**), pero conviene revalidar `securityVersion` / `FOR SHARE` dentro de la transacción de `AuthService.refresh` en `6.3.7B.3` para evitar que sobreviva un `refreshToken` sucesor con el rol nuevo.
4. **`AccountDeletionService.adminDeactivateUser` en `UsersModule`:**
   - No está expuesto por ninguna ruta HTTP, y `AdminService.softDeleteUser` fue endurecido en `admin.service.ts` para bloquear `SUPER_ADMIN`, `ADMIN` y `BAR` bajo `ROLE_GOVERNANCE_ADVISORY_LOCK_KEY`. Si en fases posteriores se invoca `AccountDeletionService.adminDeactivateUser` directamente desde otro módulo, deberá replicar la misma guarda de rol administrativo.

---

## 7. Revisión Final (`6.3.7B.2.1`)

Se verificaron uno a uno los ocho puntos de cierre antes del commit local:

1. **Autorización efectiva del actor (`MANAGE_USERS` incluido):** Confirmada en `PermissionsGuard` (`@RequirePermissions(AuthPermission.MANAGE_USERS)`) y de manera autónoma dentro de `AdminService.setUserRole` + `assertRoleHierarchyPolicy` (`isAdministrativeRole(actor.role) && hasPermission({ role: actor.role }, AuthPermission.MANAGE_USERS)` sobre el actor vivo recargado en BD).
2. **Ausencia de `passwordHash` y otros secretos en todas las respuestas:** Confirmada tanto en cambios efectivos como en respuestas idempotentes mediante `ADMIN_USER_ROLE_SELECT` + `toAdminUserRoleResponse`.
3. **Protección del último `SUPER_ADMIN` y caminos alternativos:** Confirmada en `setUserRole` (pre-check de otros `SUPER_ADMIN` activos + lock global + post-check `count >= 1` antes del `COMMIT`), en `deleteOwnAccount` / `deleteOwnUserAccount` / `deleteOwnBarAccount` (rechazo `403` para `ADMIN`/`SUPER_ADMIN`) y en `AdminService.softDeleteUser` (bloqueo `403` sobre `ADMIN`/`SUPER_ADMIN` bajo el mismo `ROLE_GOVERNANCE_ADVISORY_LOCK_KEY`).
4. **Compatibilidad del orden de advisory locks:** Grafo global estrictamente acíclico de 2 niveles: Nivel 0 = `ROLE_GOVERNANCE_ADVISORY_LOCK_KEY` (`admin:role-governance:v1`), Nivel 1 = `userAccountAdvisoryLockKey(canonicalTargetId)` (`account-delete:${lowercaseUuid}`, idéntico al empleado por `AccountDeletionService` y `BarAccountDeletionService`). `CommercialLeadsService` usa espacio de claves disjunto y `BarMissions` usa `FOR UPDATE` solo en mutaciones de `bars` (`setUserRole` solo hace `SELECT` sobre `bars`). Sin ciclos de interbloqueo posibles.
5. **Ausencia de carreras entre cambios de rol, eliminación y refresh:**
   - `setUserRole ↔ setUserRole`: serializado por `ROLE_GOVERNANCE_ADVISORY_LOCK_KEY` + CAS `updateMany` sobre `(id, deletedAt: null, role, securityVersion)`.
   - `setUserRole ↔ deleteOwnAccount`: serializado en ambos órdenes de llegada por `userAccountAdvisoryLockKey(canonicalTargetId)` (validado en ambos órdenes en `admin-role-security.spec.ts`).
   - `setUserRole ↔ AuthService.refresh`: si `setUserRole` confirma antes del reclamo transaccional de `refresh`, el reclamo atómico `where: { id, revokedAt: null }` obtiene `count: 0` y rechaza `401`; en cualquier orden, `JwtStrategy` exige `sv` vigente y recarga `role` desde PostgreSQL (cero retención de privilegios).
6. **Revocación transaccional de `refreshTokens`:** Ejecutada dentro de la misma `prisma.$transaction` que actualiza `role` e incrementa `securityVersion`; cualquier fallo intermedio revierte íntegramente ambos cambios.
7. **Resiliencia ante fallos Redis / WebSocket post-commit:** Tanto `realtime.disconnectUser` como `accessRevocation.forceDisconnect` están envueltos en bloques `try/catch` independientes tras el `COMMIT` de PostgreSQL; si fallan, registran advertencias estructuradas sin revertir el cambio confirmado, sin omitir el log de auditoría `admin_user_role_changed` y sin devolver un falso `500`.
8. **Idempotencia al solicitar el mismo rol:** Tras validar autorización jerárquica y prohibición de auto-cambio, si `target.role === role`, retorna `200` con la vista sanitizada sin ejecutar `updateMany`, sin incrementar `securityVersion`, sin revocar `refreshTokens` vigentes y sin desconectar sockets.

**Conclusión de la revisión:** No se detectó ningún defecto funcional nuevo; commit local autorizado.

---

## 8. Estado Git al cierre de `6.3.7B.2.1`

- **Repositorio:** `C:\Users\Beto\Documents\vesper\backend`
- **Rama activa:** `feature/backend-security-hardening`
- **Commit padre preservado (`SEC-7A-01`):** `ec62849401d44cb98d8e7aeac73294b46149ff7d`
- **`main`:** `01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38` (intacta)
- **Commit local `6.3.7B.2.1`:** `fix(security): enforce administrative role hierarchy and session revocation` incluyendo exclusivamente los **9 archivos** de `SEC-7A-02` (`2` modificados + `6` nuevos en `src/modules/admin` + esta acta). El hash resultante se registra en el puntero documental de raíz para evitar autorreferencia.
- **Sin `merge`, `push` ni `deploy`.**
