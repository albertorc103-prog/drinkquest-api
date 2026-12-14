# FASE 6.3.7E.5 / E.6 — Acta de ejecución distribuida

**Fecha:** 2026-12-14  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `integration/cloud-it`  
**Commit live:** `8fa981b3d120758528087c9aa75a9aed09b8533e`  
**Preflight:** `docs/FASE6_3_7E5_E6_DISTRIBUTED_PREFLIGHT.md`  
**Destinos:** `https://drinkquest-api-integration-test-01.onrender.com` y `https://drinkquest-api-integration-test-02.onrender.com`  
**Servicios:** IT-01 `srv-dccos7brjlhs739od40g`, IT-02 `srv-dcg06dks728c73eou7ug`

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto | Recibido |
| 2 | Ejecución real E.5 autorizada | Ejecutada |
| 3 | Ejecución real E.6 autorizada | Ejecutada |
| 4 | Auditoría y entregables | Acta creada |
| 5 | Restricciones | Respetadas |

Autorizaciones locales `DRINKQUEST_IT_HTTP_E2E_AUTHORIZED=1` y `DRINKQUEST_IT_E5E6_EXECUTE=1` se activaron solo durante cada runner y se retiraron al terminar. No se escribieron en Render.

## 1. Offline previo

```text
OFFLINE_RESIDUAL_AUDIT=PASS
OFFLINE_E5_E6_PREP=PASS
OFFLINE_E5_E6_RUNNER=PASS
OFFLINE_RESIDUAL_STARTUP=PASS
```

## 2. E.5 HTTPS

Ventana: `2026-12-14T15:42:52.656Z` → `2026-12-14T15:44:54.789Z`.  
Resultado: **20 PASS, 0 FAIL, 1 SKIP, 0 BLOCKED**. Seguridad de destinos: PASS. Rate limiting por IP: **no certificado** (`TRUST_PROXY_HOPS=0`).

| Caso | Instancia | HTTP | Latencia ms | Veredicto | Observación |
|------|-----------|------|-------------|-----------|-------------|
| E5-H1 health | IT-01 | 200 | 22834 | PASS | database/redis/auth ok, storage degraded. Latencia incluye despertar Free. |
| E5-H2 DTO login inválido | IT-01 | 400 | 241 | PASS | sanitizado |
| E5-H2 campo no permitido | IT-01 | 400 | 149 | PASS | `forbidNonWhitelisted` |
| E5-H3 sin token | IT-01 | 401 | 205 | PASS | sanitizado |
| E5-H4 bearer inválido | IT-01 | 401 | 154 | PASS | sanitizado |
| E5-H5 origen propio | IT-01 | 204 | 114 | PASS | `Access-Control-Allow-Origin` coincide |
| E5-H5 origen ajeno | IT-01 | 404 | 261 | PASS | origen `https://evil.example.invalid` no reflejado |
| E5-H1 health | IT-02 | 200 | 17358 | PASS | database/redis/auth ok, storage degraded |
| E5-H2 DTO login inválido | IT-02 | 400 | 175 | PASS | sanitizado |
| E5-H2 campo no permitido | IT-02 | 400 | 106 | PASS | `forbidNonWhitelisted` |
| E5-H3 sin token | IT-02 | 401 | 109 | PASS | sanitizado |
| E5-H4 bearer inválido | IT-02 | 401 | 96 | PASS | sanitizado |
| E5-H5 origen propio | IT-02 | 204 | 103 | PASS | origen propio reflejado |
| E5-H5 origen ajeno | IT-02 | 404 | 171 | PASS | origen ajeno no reflejado |
| E5-H6 rate limit alternado | IT-01/IT-02 | 401×6, luego 429 | 1042 total; 359, 137, 116, 104, 109, 109, 107 | PASS observacional | `NOT_IP_CERTIFIED`. 429 apareció al séptimo intento compartido. |
| E5-H7 HTTP 503 | — | — | — | SKIP | No se indujo caída de Redis ni de PostgreSQL. |
| E5-SAN respuestas | ambas | 400/401 | — | PASS | 15 respuestas revisadas, 0 sin sanitizar |
| E5-H4 rol USER | IT-01 | 403 | 259 | PASS | registro fixture 201 |
| E5-REV logout-all entre instancias | IT-01 → IT-02 | logout-all 201; `/users/me` previo 200; posterior 401; refresh 401 | 363 | PASS | revocación distribuida de tokens |
| E5-CLEAN | IT-02 / IT-01 | 201 | — | PASS | fixtures eliminados |

Fixtures E.5:

- `e5e6.pmxng18ie.perm@it.drinkquest.invalid` eliminado
- `e5e6.rmxng1a5t.rev@it.drinkquest.invalid` eliminado

El email de E5-H6 no crea cuenta. No se tocaron claims E.4 ni cuentas ajenas.

## 3. E.6 WSS

Ventana: `2026-12-14T15:45:16.015Z` → `2026-12-14T15:46:48.753Z`.  
Preflight y salud E.5 permitieron la corrida.  
Resultado: **14 PASS, 1 FAIL, 0 SKIP, 0 BLOCKED**.

| Caso | HTTP / evento | Latencia ms | Veredicto | Observación |
|------|---------------|-------------|-----------|-------------|
| E6-W0 handshake sin token | `engine_open`, `chat_connect_error` | — | PASS | rechazado |
| E6-W1 conexión IT-01 | `engine_open`, `chat_connected` | 342 | PASS | JWT fixture |
| E6-W2 conexión IT-02 | `engine_open`, `chat_connected` | 370 | PASS | JWT de la sesión cruzada |
| E6-DTO `join_room` inválido | `chat_exception` | — | PASS | sanitizado, sin ack de éxito |
| E6-DTO `typing` inválido | `chat_exception` | — | PASS | sanitizado, sin ack de éxito |
| E6-W3 logout-all | HTTP 201; peer desconectado | 147 | PASS | IT-02 cerró el socket tras logout-all en IT-01 |
| E6-W3 refresh posterior | 401 | 280 | PASS | sanitizado |
| E6-W5 handshake revocado | `engine_open`, `chat_connect_error` | — | PASS | access revocado rechazado |
| E6-W4 cambio de contraseña | HTTP 201; refresh anterior 401; peer **no** desconectado en 20 s | 3351 | **FAIL** | La revocación del refresh cruzó instancias. La desconexión WSS del peer no se observó en la ventana. |
| E6-LO1 logout individual | HTTP 200; peer desconectado; refresh 401 | 237 | PASS | solo la familia cerrada |
| E6-KEEP sesión legítima | `/users/me` 200; refresh 201; socket abierto | — | PASS | la otra sesión del mismo fixture siguió válida |
| E5-H4-role | 403 | 133 | PASS | USER contra `/api/v1/admin/users` |
| E6-CLEAN A/B/C | 201 | — | PASS | tres fixtures eliminados |

Fixtures E.6:

- `e5e6.e6-mxng1zox.a@it.drinkquest.invalid` eliminado
- `e5e6.e6-mxng1zox.b@it.drinkquest.invalid` eliminado
- `e5e6.e6-mxng1zox.c@it.drinkquest.invalid` eliminado

No hubo violación de aislamiento ni efecto sobre cuentas ajenas.

## 4. Auditoría residual sin Shell

Render Free no ofrece Shell. El procedimiento queda adaptado a arranque controlado en IT-01, antes de escuchar HTTP, sin endpoint público:

- Tooling: `tools/fase6-3-7e5-residual-startup-audit.mjs`
- Default apagado
- Solo IT-01, harness apagado, autorización explícita
- Lecturas `SCAN`, `EXISTS`, `TTL`, `TYPE`
- Claims preservados
- Sin deploy en esta fase

La auditoría residual real queda **BLOCKED** hasta un despliegue posterior autorizado del arranque controlado. No se ejecutó y no se cuenta como PASS.

## 5. Pendientes

| Pendiente | Estado |
|-----------|--------|
| Trust Proxy / certificación de rate limiting por IP | Pendiente. `TRUST_PROXY_HOPS=0`. E5-H6 es observacional y `NOT_IP_CERTIFIED`. |
| HTTP 503 por indisponibilidad de Redis | SKIP. No se provocó caída. |
| npm audit | Pendiente antes de producción. |
| Desconexión WSS tras cambio de contraseña | FAIL observado en E6-W4. |
| Auditoría residual live | BLOCKED: sin Shell y sin deploy del arranque controlado. |
| Vigencia de PostgreSQL IT por API | Sigue sin confirmar: listado Postgres devolvió 403 en el preflight. |

## 6. Restricciones respetadas

Solicitudes funcionales solo a IT-01 e IT-02, con destinos exactos validados. Sin producción modificada. Sin backend local. Sin R1–R8. Sin caída de PostgreSQL ni Redis. Sin jobs PENDING. Sin variables Render modificadas. Sin contratación. Sin secretos impresos. Sin commit, push, merge ni deploy.
