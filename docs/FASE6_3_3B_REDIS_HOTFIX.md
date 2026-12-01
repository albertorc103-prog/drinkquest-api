# Fase 6.3.3B — Hotfix Redis DB 0 (local)

**Rama:** `hotfix/redis-db-zero` (desde `main` @ `beea8ee`)  
**Push / merge / deploy:** **no** en esta fase — pendiente autorización explícita.  
**Auto-Deploy Render:** Off (no tocar).

---

## 1. Causa raíz confirmada

1. `REDIS_URL` de producción incluye índice lógico `/22`.
2. Render/Upstash solo admiten DB `0` → `SELECT 22` →  
   `ERR Only 0th database is supported! Selected DB: 22`.
3. Fallback defectuoso `new Redis(urlString, { db: 0 })`: ioredis aplica `defaults()` y el `db` de la URL **gana** sobre `{ db: 0 }`.
4. `AccessRevocationService` hacía `duplicate()` **sin** listener `error` →  
   `[ioredis] Unhandled error event: … Selected DB: 22`.

No hay `db: 22` hardcodeado en TypeScript. Origen: env + construcción insegura.

---

## 2. Archivos modificados

| Archivo | Cambio |
|---|---|
| `src/common/redis/redis-url.util.ts` | Opciones siempre con `db: 0`; elimina fallback URL-string; TLS/password decode; `duplicateRedisClient`; error handler |
| `src/common/redis/redis.module.ts` | Usa `createRedisClient` / `createRedisClientFromOptions` |
| `src/common/auth/access-revocation.service.ts` | `duplicate({ db: 0 })` + error listener antes de subscribe; cierre ordenado |
| `src/common/redis/redis-url.util.spec.ts` | **Nuevo** — matrix URL / TLS / host-port / duplicate |
| `src/common/auth/access-revocation.service.spec.ts` | Lifecycle, canal, error observable, orden listener |
| `src/modules/auth/auth-fase51.spec.ts` | Stub `AccessRevocation` en `JwtStrategy` (suite rota en tipado desde beea8ee) |
| `docs/FASE6_3_3B_REDIS_HOTFIX.md` | Este informe |

**Sin cambios:** `redis.config.ts` (sigue leyendo `REDIS_URL` / host/port), migraciones, `package.json` deps, Stripe, Storage, mail, Android, web.

---

## 3. Diff funcional (resumen)

- Construcción **solo** vía objeto de opciones (`host`, `port`, `username`, `password`, `tls`, `db: 0`).
- `normalizeRedisUrl` elimina path `/N` y query `db=`.
- `createRedisClient` / `createRedisClientFromOptions` fuerzan `db: 0` al final (gana sobre overrides).
- `duplicateRedisClient(client, source, onError)` → `duplicate({ db: 0 })` + `on('error')` inmediato.
- Prefijos de claves **intactos:** `auth:revoked:`, canal `auth:force_disconnect`.
- **Sin** `keyPrefix` global nuevo.
- Fail-open de denylist **sin cambios** de política.

---

## 4. Validación de seguridad (documentada)

| Check | Resultado |
|---|---|
| Denylist con Redis OK | `markRevoked` / `isRevoked` unitarios PASS; claves `auth:revoked:{id}` |
| Namespace / prefijos | Sin `keyPrefix`; claves existentes no se invalidan por este hotfix |
| Canal | Sigue `auth:force_disconnect` |
| Errores observables | Primary: `redis_client_error` (stdout JSON, sin credenciales). Subscriber: `access_revocation_subscriber_error` vía Nest Logger |
| Health cliente principal | `GET /api/v1/health` → `redis.ping()` sobre `REDIS_CLIENT` |
| Subscriber vs primary | Subscriber puede fallar solo; detectar logs `access_revocation_subscriber_*` mientras health primary `ok` |
| Fail-open | `isRevoked` / `markRevoked` ante Redis caído no tumban API; riesgo: access JWT residual hasta expiry/`securityVersion`/ausencia de user en DB. **Política no cambiada.** |

---

## 5. Resultado exacto de pruebas

Comando:

```text
npx jest src/common/redis/redis-url.util.spec.ts \
  src/common/auth/access-revocation.service.spec.ts \
  src/modules/auth/strategies/jwt.strategy.spec.ts \
  src/modules/auth/auth-session.spec.ts \
  src/modules/auth/auth-fase51.spec.ts \
  src/modules/users/account-deletion.service.spec.ts \
  src/modules/users/bar-account-deletion.service.spec.ts \
  src/modules/users/account-deletion.concurrency.spec.ts \
  --no-coverage --forceExit
```

**Resultado:** `Test Suites: 8 passed` · `Tests: 88 passed` · exit `0`.

Cobertura hotfix: URL sin índice, `/0`, `/22`, `?db=22`, password URL-encoded, `rediss://` TLS, host/port, `options.db=0` primary+duplicate, error handlers, denylist JWT, subscribe canal, destroy/quit.

Sin conexión a Redis de producción. Sin infra local nueva.

---

## 6. Resultado de compilación

| Paso | Resultado |
|---|---|
| `npx prisma validate` | OK |
| `npx prisma generate` | OK (v6.19.3) |
| Migraciones locales | **58** intactas (`migrate:check` OK) |
| `npm run render:build` | OK (migrate:check + generate + nest build + build:seed) |
| Dependencias nuevas | **Ninguna** |

---

## 7. Riesgos residuales

1. `REDIS_URL` en Render puede seguir con `/22` (no se modifica en esta fase); el código debe ignorarlo — verificar en prod tras deploy.
2. Fail-open: si Redis cae, denylist no bloquea access residual (mitigado por hard-delete DB + `securityVersion`).
3. Subscriber independiente: health `redis: ok` no garantiza pub/sub; vigilar logs `access_revocation_subscriber_error`.
4. Si otro servicio comparte la misma instancia Redis DB 0 sin prefijos, sigue habiendo riesgo de colisión de claves (preexistente; no introducido aquí).

---

## 8. Commit local

Rama: `hotfix/redis-db-zero`  
Commit: `2a2d4be35a7bd2ba864aecf0b5e88afa0a221b16` (`2a2d4be`)  
Mensaje: `fix(redis): force db 0 and handle revocation subscriber errors`

**No push. No merge a main.**

---

## 9. Procedimiento de integración y despliegue (cuando se autorice)

1. Revisar diff en `hotfix/redis-db-zero`.
2. `git push -u origin hotfix/redis-db-zero` (solo con OK).
3. Abrir PR → `main` (o merge FF autorizado).
4. Confirmar Auto-Deploy **Off**.
5. Manual Deploy del commit mergeado en Render `drinkquest-api`.
6. **No** cambiar `REDIS_URL` en el primer deploy del hotfix (opcional higiene después).
7. **No** FLUSHDB/FLUSHALL / borrar claves.
8. Validar plan §10.
9. Solo entonces valorar quitar `/22` de `REDIS_URL` (cosmético si el código fuerza 0).

---

## 10. Plan de validación Redis en producción (post-deploy)

1. Logs Render: **ausencia** de `Selected DB: 22` y de `Unhandled error event` ioredis.
2. `GET /api/v1/health` → `redis: "ok"` (o equivalente).
3. Buscar en logs: no debe haber `access_revocation_subscriber_error` recurrente.
4. Humo auth: login + refresh (PG) OK.
5. Opcional staging/interno: eliminación de cuenta de prueba → denylist + disconnect (sin tocar cuentas reales).
6. RO PG (herramienta existente) si se desea reconfirmar migraciones; **no** es bloqueante de este hotfix Redis.
7. Mantener Auto-Deploy Off hasta estabilizar 24 h.
