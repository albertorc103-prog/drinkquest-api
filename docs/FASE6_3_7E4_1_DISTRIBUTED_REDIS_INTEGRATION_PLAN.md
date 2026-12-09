# Fase 6.3.7E.4.1 — Preparación de integración Redis distribuido

**Estado:** PLANIFICACIÓN OFFLINE. Sin aprovisionar Redis · sin conectar · sin pruebas reales.  
**Fecha:** 2026-12-08  
**Workspace:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD:** `ce78b797970aedd85980c1366f9e29a11d094631`

---

## 1. Cierre formal E.3 (consolidado)

| Ítem | Resultado |
|------|-----------|
| E.3.2 account-deletion IT | **11 PASS** · 0 FAIL · 0 SKIPPED |
| PostgreSQL IT | **60** migraciones · **67** tablas |
| E.3.4 residual | **PASS** (fixtures dominio 0 · lifecycle 0) |
| Jobs `storage_deletion_jobs` PENDING | **6** preservados (política PRESERVE) |
| E.3.5 / E.3.5a async mínimo | `RUN_MINIMAL_ASYNC_DIAG=PASS` · `TERMINATION=CONFIRMED` · ExitCode=0 · HasExited=1 · Killed=0 · sin timeout |
| Credenciales | Limpieza confirmada |

### 1.1 Actas E.3 (índice)

| Acta | Path |
|------|------|
| E.3.1 prep | `docs/FASE6_3_7E3_1_ACCOUNT_DELETION_INTEGRATION_PREPARATION.md` |
| E.3.3 residual prep | `docs/FASE6_3_7E3_3_ACCOUNT_DELETION_INTEGRATION_AUDIT.md` |
| E.3.5 / 3.5a async | `docs/FASE6_3_7E3_5_ASYNC_RESOURCE_DIAGNOSTIC.md` |

### 1.2 Transferencias fuera de E.4.1

| Deuda | Destino |
|-------|---------|
| Jest `--forceExit` / `--detectOpenHandles` suite completa | **Auditoría final E.11** (no afirmar que el diag mínimo Node resuelve toda la suite Jest) |
| FCM family / lifecycle backfill / DEFERRED worker | E.5–E.10 según plan D.13 / E.3.3 |
| Seis jobs PENDING | PRESERVE hasta política ops explícita |

**E.3 cerrado** para el eje account-deletion + residual PG + diag mínimo Prisma. Siguiente eje: **Redis distribuido IT**.

---

## 2. Inventario de componentes Redis (código)

| Componente | Path / notas |
|------------|----------------|
| **RedisThrottlerStorage** | `src/common/throttler/redis-throttler.storage.ts` · wire `app.module.ts` |
| **Lua HTTP** | `INCREMENT_LUA` (inline): INCR/PEXPIRE + bloqueo atómico; prefijo `dq:thrtl:v1:` |
| **Rate limit WS** | `src/sockets/ws-event-rate-limit.redis.ts` · `CONSUME_LUA` · prefijo `dq:wsrl:v1:` · gateway `chat.gateway.ts` |
| **WS fallback memoria** | `ws-event-rate-limit.util.ts` (por proceso; no fail-closed 503) |
| **Connection lifecycle** | `redis.module.ts` + `redis-url.util.ts` + `redis.config.ts` · `REDIS_CLIENT` |
| **TLS / DB** | `rediss://` → `tls: {}`; fuerza `rejectUnauthorized: true`; **db lógico 0** (ignora `/N` y `?db=`) |
| **Presence TTL** | `online-presence.util.ts`: TTL **120 s**, renew **40 s**; claves `online:{userId}`, `online_sock:{userId}:{socketId}` |
| **Denylist sesiones** | `access-revocation.service.ts`: `auth:revoked:{userId}`, `auth:revoked_sid:{familyId}` (TTL ~20 min) |
| **Pub/Sub revocación** | Canal `auth:force_disconnect`; `duplicateRedisClient` subscriber; JSON v1 + legacy |
| **Fail-closed throttle** | Env `THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE` → 503 `THROTTLE_BACKEND_UNAVAILABLE` (HTTP); default = fallback memoria |
| **Otros** | Stripe locks/watermarks `dq:stripe:*`; email verify attempts |

### 2.1 Hallazgos D.4–D.7 (relevantes IT)

| Acta | Relevancia Redis IT |
|------|---------------------|
| **D.4** | WS rate limit in-memory; throttle HTTP Redis → D.7 |
| **D.5** | Presence TTL/renew; lectura fail-closed; smoke multi-instancia **pendiente** |
| **D.6** | `markSessionRevoked` + `forceDisconnect(sv)`; denylist eliminación vs logout |
| **D.7** | Throttle+WS Lua distribuido; fail-closed opt-in; **prueba 2 procesos con Redis real pendiente** |

Tests actuales: **mocks / in-memory / lazyConnect** — **ninguna** suite contra Redis cloud.

---

## 3. Matriz: Redis real vs E.5 / E.6

| # | Caso | Redis cloud real | 2 procesos Node | ¿Backend Nest completo? | Fase |
|---|------|------------------|-----------------|-------------------------|------|
| R1 | `PING` / connect `rediss://` + TLS + db0 | Sí | 1 cliente | No (harness ioredis) | **E.4.2+** |
| R2 | Lua HTTP: contador compartido entre 2 clientes | Sí | 2 clientes independientes | No | **E.4** |
| R3 | Lua WS: contador compartido | Sí | 2 clientes | No | **E.4** |
| R4 | Fail-closed HTTP ante outage simulada | Sí (kill/ACL/firewall IT) | 1–2 | Opcional módulo Nest mínimo | **E.4** / E.5 |
| R5 | Presence SET/EXPIRE/renew observable | Sí | 1–2 | Preferible gateway; posible harness claves | **E.4** parcial |
| R6 | Pub/Sub `auth:force_disconnect` A→B | Sí | 2 publishers/subscribers | Ideal 2 API; harness pub/sub válido primero | **E.4** |
| R7 | Denylist `auth:revoked*` TTL | Sí | 1 | No (SET/GET/TTL) | **E.4** |
| R8 | Namespace IT + cleanup solo prefijo propio | Sí | — | No | **E.4** |
| R9 | Anti-prod: rechazar URL Upstash/Render prod | Offline + preflight | — | No | **E.4** prep |
| E5a | Matriz HTTP 429/503 + trust-proxy | Sí | 2 **Web Services** | **Sí** | **E.5** |
| E5b | Health sanitizado bajo carga throttle | Sí | 2 API | Sí | **E.5** |
| E6a | Logout-all / changePassword → eviction WS | Sí | 2 API + cliente WS | **Sí** | **E.6** |
| E6b | Presence emit a amigos (E2E) | Sí | 2 API | Sí | **E.6** |

**Principio:** E.4 prioriza **componentes distribuidos** (Lua, pub/sub, claves, TLS) con clientes/procesos independientes **sin** exigir E2E Nest×2 en Render. E.5/E.6 = validación HTTP/WS con **dos instancias backend cloud**.

---

## 4. Diseño infraestructura Redis IT (Render Ohio)

### 4.1 Requisitos (sin inventar precios/planes)

| Ítem | Requisito | Estado |
|------|-----------|--------|
| Producto | Redis / Key Value **exclusivo IT** en **Render**, región **Ohio** (alineado PG IT) | **Pendiente confirmación** disponibilidad/plan en dashboard |
| URL | `rediss://` (TLS) | Obligatorio para IT cloud |
| Auth | Password/ACL de instancia IT | No reutilizar prod |
| DB lógico | **0** (código fuerza db0) | N/A SELECT |
| Red | Preferir Internal URL entre servicios Render IT; External solo para runners locales con pin | Documentar ambas; **no** mezclar con prod |
| Namespace pruebas | Prefijo dedicado p.ej. `dq:e4it:{runId}:` **además** de prefijos app; teardown **solo** claves con prefijo IT | Sin `FLUSHDB` / `FLUSHALL` |
| Identidad procesos | `DQ_IT_PROCESS_ID=A|B` (o hostname) en logs de harness | Dos procesos OS distintos |
| Outage simulada | Quitar `REDIS_URL` / puerto bloqueado / instancia pausada **IT** | Nunca tocar prod |
| Anti-prod | Deny-list hostnames Upstash/Render prod documentados; exig `rediss://`; fingerprint host en preflight (sin secretos) | Reutilizar patrón PG IT |

**Precios / cuota / SKU Render:** **no inventados** — marcar **PENDIENTE confirmación manual** en el dashboard antes de contratar.

### 4.2 Separación de capas de prueba

| Capa | Descripción | Infra |
|------|-------------|-------|
| **A. Cliente Redis IT** | Scripts/harness Node + ioredis contra KV IT | Solo Redis IT |
| **B. Dos procesos locales** | Dos Node harness (no Nest) mismo `REDIS_URL` IT | Redis IT + laptop |
| **C. Dos Web Services Render** | IT-A / IT-B mismo release + mismo Redis | Redis IT + 2 API (E.5/E.6) |

E.4.1 planifica A/B; C queda E.5+ (y E.1 §11).

### 4.3 Instrucciones exactas — aprovisionamiento manual (usuario)

1. Abrir Render Dashboard → región **Ohio**.  
2. Crear **nuevo** Key Value / Redis **no** vinculado a prod (`drinkquest-api` prod).  
3. Nombre sugerido: `drinkquest-integration-redis` (o equivalente IT).  
4. Confirmar **TLS** / connection string `rediss://…`.  
5. Copiar **Internal** URL (servicios Render) y **External** (runners locales) a un gestor de secretos — **no** al repo.  
6. Verificar que el hostname **≠** prod (acta `PRODUCTION_INFRA.md` / Upstash prod).  
7. Anotar: plan, región, fecha de creación, política de expiración instancia — **pendiente** si el UI no muestra precio hasta seleccionar plan.  
8. **No** pegar la URL en chats/logs; runners futuros: portapapeles → env proceso → `finally` limpia (patrón E.2/E.3).  
9. Opcional: ACL/usuario de solo IT si el producto lo ofrece.  
10. Documentar en ops (fuera de git si contiene secretos) el fingerprint de host para el deny-list.

### 4.4 Configuración mínima recomendada (app IT)

```text
REDIS_URL=rediss://…          # solo IT; pin host
NODE_ENV=test|production      # según servicio IT (nunca copiar secretos prod)
THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE=1   # recomendado en corridas E.4 fail-closed
DQ_IT_REDIS_KEY_PREFIX=dq:e4it:          # harness cleanup
DQ_IT_PROCESS_ID=A|B
```

No reutilizar `REDIS_URL` de prod. No `FLUSHDB`.

---

## 5. Estrategia de aislamiento y limpieza

| Regla | Detalle |
|-------|---------|
| Prefijo harness | Todas las claves de prueba bajo `dq:e4it:{runId}:*` **o** reutilizar prefijos app solo con `runId` en el key material |
| Cleanup | `SCAN` + `DEL` por prefijo de corrida; **prohibido** `FLUSHDB`/`FLUSHALL` |
| Preservar | No borrar `auth:*` / `online:*` / `dq:thrtl:*` ajenos a la corrida |
| PG jobs PENDING=6 | **No procesar** en E.4 |
| Credenciales | Portapapeles → env → finally clear (como E.2.x) |
| Dos procesos | PIDs distintos; mismo build de harness; IDs `A`/`B` en asserts de pub/sub |

---

## 6. Plan de runners seguros (futuros; no creados en E.4.1)

| Runner (nombre provisional) | Función |
|----------------------------|---------|
| `fase6-3-7e4-*-load-redis-it-url.ps1` | Carga `rediss://` IT desde portapapeles + anti-prod |
| `fase6-3-7e4-*-preflight-redis-it.mjs` | TLS, host pin, PING, db0, sin secretos en log |
| `fase6-3-7e4-*-run-distributed-harness.ps1` | Lanza procesos A/B · Lua share · pub/sub · cleanup prefijo |
| OfflineSimulation | Gates sin red (como E.2/E.3) |

**GO para escribir runners:** Redis IT provisionado + URL IT confirmada ≠ prod + autorización explícita.

---

## 7. Criterios GO / NO_GO

### GO → E.4.2 (preflight/harness real)

- Acta E.4.1 aceptada  
- Instancia Redis IT Ohio creada y **confirmada** distinta de prod  
- `rediss://` + auth IT  
- Deny-list host prod documentado  
- Autorización para conectar (prompt posterior)  

### NO_GO

- Reutilizar Redis/Upstash prod  
- `redis://` sin TLS hacia cloud público  
- `FLUSHDB` o limpieza global  
- Afirmar cobertura Jest multi-instancia sin harness  
- Contratar plan sin confirmación de precio/disponibilidad en UI  

### GO cierre eje Redis (más adelante)

- R1–R8 PASS con evidencia  
- Cleanup prefijo verificado  
- Pub/sub A→B &lt; umbral documentado (p.ej. 2 s, alineado E.1/D.13)  
- Transferencia E.5/E.6 para E2E Nest×2  

---

## 8. Dependencias

| Dependencia | Notas |
|-------------|-------|
| PG IT | Ya cerrado E.2/E.3; E.4 Redis **no** requiere nuevas migraciones |
| Render Ohio KV | **Pendiente** aprovisionar |
| Dos Web Services | Solo para E.5/E.6; no bloquea harness E.4 |
| ioredis en repo | Ya usado; sin upgrade de deps en E.4.1 |
| Precio/plan Render | **Pendiente confirmación manual** |

---

## 9. Restricciones respetadas (E.4.1)

Sin crear servicios · sin contratar · sin conectar Redis/PG · sin pruebas reales · sin Docker/backend local · sin tocar jobs PENDING · sin migrate/backfill · sin cambiar código productivo · sin prod/Render/main/Android/web · sin secretos · sin commit/push/deploy · hardenings D/E preservados.
