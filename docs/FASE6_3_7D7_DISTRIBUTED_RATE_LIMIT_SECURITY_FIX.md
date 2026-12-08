# FASE 6.3.7D.7 / D.7.1 — Rate limiting distribuido y seguridad operativa (`SEC-7A-20`)

**Fecha:** 2026-12-07  
**Fases:** `6.3.7D.7` implementación · `6.3.7D.7.1` cierre adversarial + commit local  
**Hallazgo:** `SEC-7A-20`  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `f80c54533d69cd1f43104d3c8d82224cfa60625b`  
**Estado:** cierre local autorizado (sin merge / push / deploy).

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7d7-backend-20261207-232417\` |
| Bundle SHA-256 | `74FC662699BA22C0981B6A830394CA1761FC54260F4480782C93050AEAB564FB` |
| HEAD baseline | `f80c545` |
| Extra | D.1/D.4 límites, FCM migrate, TOCTOU R2, TRUST_PROXY_HOPS, legacy fid |

---

## 2. Arquitectura (post revisión adversarial)

### HTTP — `RedisThrottlerStorage`

| Elemento | Diseño definitivo |
|----------|-------------------|
| Storage | `ThrottlerModule.forRootAsync` → `RedisThrottlerStorage` |
| Interfaz | Compatible `ThrottlerStorage.increment(key,ttl,limit,blockDuration,throttlerName)` Nest v6 |
| Unidades | Nest pasa **ttl/block en ms**; Redis `PEXPIRE`/`SET PX` en ms; `timeToExpire` / `timeToBlockExpire` en **segundos** |
| Namespace | `dq:thrtl:v1:{sha256(throttler\|tracker)[:40]}` + `:h` / `:b` |
| Atomicidad | **Lua** único: PTTL bloqueo + INCR + PEXPIRE + SET bloqueo (sin ventana sin TTL) |
| Trackers | IP + `user:<sub>` independientes (D.1 / `AppThrottlerGuard`) |
| PII | Solo huella; sin email/IP en claro en Redis |
| Ready-check | Si `client.status !== 'ready'` → **no** emite comando (evita cola offline) |
| Timeout | 250 ms; respuesta tardía ignorada para HTTP (hit Redis posible → sesgo conservador) |
| Conexiones | Reutiliza `RedisService` primario; sin pool extra; sin timers huérfanos (`clearTimeout`) |

### WebSocket — `consumeWsEventRateLimitDistributed`

| Elemento | Diseño definitivo |
|----------|-------------------|
| Namespace | `dq:wsrl:v1:{sha256(userId\|event)[:40]}` (sin colisión con HTTP/presencia/revocación) |
| Atomicidad | Lua; rechazo **no** consume hit |
| Reconexión | Misma cuenta → misma clave (no evasión por socket/sesión WS) |
| Ready-check + timeout | Igual criterio (200 ms) |
| Cuotas | Sin cambio (`WS_EVENT_RATE_LIMITS`) |

### Alternancia HTTP / WS

`POST chat/.../messages` (HTTP `@Throttle` 60/min) y `send_message` WS (60/min) usan **contadores distintos** (namespaces/transportes distintos). Techo dual-canal = suma. No se unificaron (no cambio de cuotas). Auth sensible es solo HTTP.

### Compatibilidad

Health, B.5 Redis URL/DB0, presencia, revocación, contratos Android/web: **sin cambio de contrato**. Prefijos `auth:revoked*`, presencia y `dq:thrtl` / `dq:wsrl` no colisionan.

---

## 3. Política definitiva de fallos y recuperación

| Escenario | Comportamiento | Garantía real |
|-----------|----------------|---------------|
| Redis `ready` | Contadores **globales** compartidos | Techo multi-instancia efectivo |
| Redis no ready / error / timeout | Fallback **memoria del proceso** (default) | Límites **locales**; **nunca ilimitado**; **no** techo global |
| Fail-closed opcional | `THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE=1` → HTTP **503** `THROTTLE_BACKEND_UNAVAILABLE` | Niega tráfico en vez de local-only |
| Redis intermitente | Tras recuperación se vuelve a Lua/Redis | Posible desalineación breve memoria↔Redis (transición) |
| Timeout + Redis tarde | Respuesta ya usó memoria; hit Redis puede quedar | Sesgo conservador en Redis |
| Reinicio instancia en outage | Memoria se pierde; al volver Redis manda | Sin acumulación ilimitada (prune + hard cap 8k) |
| Operaciones sensibles (auth) | Siguen `@Throttle` estrictos; con Redis sano son globales | Con outage + default: N×límite por instancia — **no** afirmar global |
| Funciones sociales (feed/chat) | Mismo storage; cuotas altas existentes | Igual política de fallos |

**Evaluación fail-closed 503:** implementado como opt-in. Default = fallback local por disponibilidad de login ante blips Redis. Deployments que prioricen techo estricto en auth pueden activar el flag (sin tocar variables Render en esta fase).

**No se afirma** que el fallback local conserve límites globales.

---

## 4. Configuración Redis / TLS / planes

| Control | Estado |
|---------|--------|
| Hotfix DB 22→0 | Preservado |
| `rediss://` + verificación cert | Preservado (no `rejectUnauthorized: false`) |
| Production `redis://` externo | Warning `redis_url_insecure_scheme_production` (fingerprint; sin credenciales) |
| Cliente / subscriber | Sin conexiones throttler extra |
| Render env | **No modificadas** |

### Auditoría comercial (sin cambio de reglas/precios)

| Plan | Código actual | Nota |
|------|---------------|------|
| Explorer | `promoEnabled=true`, tope **3** activas | Discrepancia: política comercial describe Explorer **sin promociones**; código permite hasta 3 |
| Mixologist | `promoEnabled=true`, tope `null` | Ilimitado en código |
| Legend | `promoEnabled=true`, tope `null` | Ilimitado en código |

---

## 5. Archivos SEC-7A-20

### Nuevos

- `src/common/throttler/redis-throttler.storage.ts` (+ spec adversarial)
- `src/sockets/ws-event-rate-limit.redis.ts` (+ spec)
- `docs/FASE6_3_7D7_DISTRIBUTED_RATE_LIMIT_SECURITY_FIX.md`

### Modificados

- `src/app.module.ts`
- `src/sockets/chat.gateway.ts`
- `src/common/redis/redis.module.ts` / `redis-url.util.ts` (+ specs)
- `src/modules/subscriptions/subscription-plan.util.ts` (comentario)

**No modificados:** cuotas `@Throttle`, `main.ts`, Android, web, Render, schema, planes/precios.

---

## 6. Resultados de prueba

| Suite | D.7 | D.7.1 cierre |
|-------|-----|--------------|
| Focales SEC-7A-20 (`redis-throttler` / `ws-event-rate-limit.redis` / `redis-url.util`) | 31 PASS | **38 PASS** |
| Focales + gateway/feed/app-throttler | — | **75 PASS** (7 suites) |
| Regresión D.1–D.7 | 350 PASS | **357 PASS** (35 suites) |
| Suite completa | 926 PASS / 13 FAIL / 11 skip | **933 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| Prisma / tsc | PASS | **PASS** |

**E/F — Redis multi-instancia real:** pendiente (no conectar Redis ni iniciar backend). Cobertura simulada: dos storages/eval compartidos, concurrencia, TTL/unidades ms→s, timeout tardío, status≠ready, fail-closed 503, recuperación, reconexión WS.

---

## 7. Limitaciones / E/F

1. Dos procesos Nest + Redis real (staging).
2. HTTP 429 E2E con storage Redis en staging.
3. Unificación opcional de contadores HTTP↔WS para chat (fuera de alcance; cambiaría cuotas efectivas).
4. Decisión de negocio Explorer sin promo vs tope 3.
5. Activar o no `THROTTLE_FAIL_CLOSED_ON_REDIS_OUTAGE` en ops.

---

## 8. Estado Git

Commit local D.7.1 autorizado tras revisión satisfactoria. Sin merge / push / deploy.
