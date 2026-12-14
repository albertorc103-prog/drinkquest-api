# FASE 6.3.7E.5 / E.6 — Preflight de integración distribuida

**Fecha:** 2026-12-14  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `integration/cloud-it`  
**Commit live:** `8fa981b3d120758528087c9aa75a9aed09b8533e`  
**Alcance:** cierre de infraestructura en solo lectura, preparación de auditoría residual y runners E.5/E.6. Sin pruebas HTTP/WS funcionales, sin auditoría residual real, sin cambios de variables Render, sin commit/push/merge/deploy.

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto | Recibido |
| 2 | Cierre infraestructura | Consultado |
| 3 | Auditoría residual E.4 | Preparada, no ejecutada |
| 4 | Preparación E.5/E.6 | Runners + offline PASS |
| 5 | Restricciones | Respetadas |

## 1. Instancias

| Campo | IT-01 | IT-02 |
|-------|-------|-------|
| Nombre | `drinkquest-api-integration-test-01` | `drinkquest-api-integration-test-02` |
| ID | `srv-dccos7brjlhs739od40g` | `srv-dcg06dks728c73eou7ug` |
| URL | `https://drinkquest-api-integration-test-01.onrender.com` | `https://drinkquest-api-integration-test-02.onrender.com` |
| Plan | Free | Free |
| Región | Ohio | Ohio |
| Runtime | Node | Node |
| `NODE_VERSION` | `24.16.0` | `24.16.0` |
| Rama | `integration/cloud-it` | `integration/cloud-it` |
| Root Directory | vacío | vacío |
| Auto-Deploy | Off | Off |
| Health path | `/api/v1/health` | `/api/v1/health` |
| Commit live | `8fa981b3d120758528087c9aa75a9aed09b8533e` | `8fa981b3d120758528087c9aa75a9aed09b8533e` |
| Suspendido | no | no |
| Health | HTTP 200 | HTTP 200 |

Health observado: `database=ok`, `redis=ok`, `auth=ok`, `storage=degraded`, `mail=ok`.

Build: `npm ci && npm run migrate:check && npx prisma generate && npm run build`  
Start: `node tools/fase6-3-7e4-7-it-render-start.mjs`

Root Directory vacío en ambas. El acta E.4 queda corregida: `backend` apuntaría a la carpeta anidada, que no contiene el script de arranque IT.

## 2. Markers de arranque

IT-01, arranque `2026-12-14T15:10:28Z`:

- `cloud_it_start`
- `guard_ok instance=it-01`
- `harness_not_authorized_skip`
- `api_start instance=it-01`
- `storage_deletion_worker_disabled=1`
- `subscription_cancellation_worker_disabled=1`

Los logs históricos del 2026-12-09 conservan la corrida R1–R8 ya cerrada. El arranque vigente omite el harness. No se repitió R1–R8.

IT-02, arranque `2026-12-14T15:04:59Z`:

- `cloud_it_start`
- `guard_ok instance=it-02`
- `guard_ok pg_ok` base `drinkquest_integration_test`
- `guard_ok redis_ok` host `red-dcc7blei0phs738lpip0`
- `harness_not_authorized_skip`
- `api_start instance=it-02`
- ambos workers deshabilitados
- `harness_ran=False`

## 3. Configuración compartida

26 variables en cada instancia. Secretos comparados por igualdad y longitud, sin imprimir valores.

| Variable | Resultado |
|----------|-----------|
| `DRINKQUEST_IT_ENV` | igual, `1` |
| `NODE_ENV` | igual, `production` |
| `HOST` | igual, `0.0.0.0` |
| `NODE_VERSION` | igual, `24.16.0` |
| `TRUST_PROXY_HOPS` | igual, `0` |
| `SKIP_DB_SEED` / `SKIP_CATALOG_SYNC` | igual, `1` |
| `DRINKQUEST_IT_MIGRATE_ON_BOOT` | igual, `0` |
| `MAIL_ENABLED` | igual, `false` |
| workers storage / subscription | igual, `1` |
| Redis mode / pins | iguales, `private`, `red-dcc7blei0phs738lpip0` |
| `DRINKQUEST_IT_PG_DB_PIN` | igual, `drinkquest_integration_test` |
| `DRINKQUEST_IT_PG_HOST_PIN` | igual, longitud 26 |
| `DATABASE_URL` | igual, longitud 116 |
| `REDIS_URL` | igual, longitud 95 |
| `JWT_ACCESS_SECRET` | igual, longitud 64 |
| `JWT_REFRESH_SECRET` | igual, longitud 64, distinto del access |
| instancia | `it-01` / `it-02` |
| URLs | propias de cada host |
| harness | `RUN_REDIS_HARNESS=0`, autorización `0`, sin RUN_ID |
| `DRINKQUEST_IT_HTTP_E2E_AUTHORIZED` | ausente |
| `TRUST_PROXY` | ausente |

## 4. Cuotas y vigencia

Cuotas Free documentadas por Render:

- 750 horas de instancia Free por workspace y mes calendario.
- PostgreSQL Free: 1 GB, caduca a los 30 días de creación, gracia de 14 días. No se contrata upgrade.
- Ancho de banda incluido del plan Hobby: 5 GB/mes.
- Ambos web services están en plan Free y no suspendidos, así que siguen dentro de la cuota de instancias Free.
- La métrica de bandwidth de IT-01 respondió.

La API de Postgres devolvió **403** con la clave actual (permisos Services, Deploys y Monitoring). No se pudo leer `expiresAt`. La vigencia de PostgreSQL IT queda **sin confirmar por API**. Health `database=ok` indica que la base responde ahora, no la fecha de caducidad.

La lectura directa de Key Value `red-dcc7blei0phs738lpip0` no estuvo disponible en las rutas consultadas. Redis compartido queda confirmado por igualdad de `REDIS_URL`, pins y logs `redis_ok`.

## 5. Auditoría residual E.4

Tooling: `tools/fase6-3-7e4-residual-readonly-audit.mjs`

```text
node tools/fase6-3-7e4-residual-readonly-audit.mjs --offline
node tools/fase6-3-7e4-residual-readonly-audit.mjs --prepare
```

Ejecución real, solo en fase posterior autorizada, desde el Shell privado de IT-01:

```text
DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED=1 node tools/fase6-3-7e4-residual-readonly-audit.mjs --live
```

Reglas:

- Solo `SCAN MATCH`, `EXISTS`, `TTL`, `TYPE`.
- Namespaces: `dq:e4it:<run>:*`, `auth:revoked_sid:e44-*`, `online:u:e44-*`, `online_sock:u:e44-*`, claims, `dq:thrtl:v1:*`, `dq:wsrl:v1:*`.
- Claims `dq:e4it:harness:claimed:*` se preservan.
- Sin `DEL`, `UNLINK`, `FLUSHDB`, `FLUSHALL`, `KEYS`, `SET`.
- Sin valores ni URLs en la salida.
- No repetir R1–R8.

Offline: `OFFLINE_RESIDUAL_AUDIT=PASS`. La auditoría live no se ejecutó.

## 6. Runners E.5 / E.6

Preparación: `tools/fase6-3-7e5-e6-http-ws-prep.mjs`  
Runner: `tools/fase6-3-7e5-e6-http-ws-runner.mjs`

```text
node tools/fase6-3-7e5-e6-http-ws-prep.mjs --offline
node tools/fase6-3-7e5-e6-http-ws-runner.mjs --offline
node tools/fase6-3-7e5-e6-http-ws-runner.mjs --print-procedure
```

### 6.1 Casos

| ID | Caso | Esperado |
|----|------|----------|
| E5-H1 | Health en 01 y 02 | HTTP 200, database/redis/auth ok |
| E5-H2 | Login DTO inválido | 400 |
| E5-H3 | `GET /api/v1/users/me` sin token | 401 |
| E5-H4 | Admin sin permiso | 401 con bearer inválido; 403 con usuario USER fixture |
| E5-H5 | CORS preflight | origen propio permitido; origen ajeno no reflejado |
| E5-H6 | 12 login fallidos alternando 01/02 con email fixture | 400/401/429; etiqueta `NOT_IP_CERTIFIED` |
| E5-H7 | 503 | omitido; no se induce caída de Redis |
| E6-W1 / W2 | Socket.IO `/chat` con JWT fixture | conectado en 01 y 02 |
| E6-W3 | logout-all en 01 | WS en 02 se cierra; refresh previo → 401 |
| E6-W4 | change-password en 01 | refresh anterior en 02 → 401 |
| E6-W5 | handshake con access revocado | rechazado |

Fixtures: `e5e6.<run>.<slot>@it.drinkquest.invalid`. Limpieza solo de esos emails, con `POST /api/v1/users/me/delete` y la contraseña del fixture. Claims E.4 no se tocan.

### 6.2 TRUST_PROXY_HOPS

Mantener `0`. No exponer diagnóstico público de IP ni XFF. No imprimir IP de cliente. La observación anti-spoof, si se autoriza después, compara códigos HTTP y logs privados ya existentes, con `X-Forwarded-For` RFC 5737. Con hops=0 no se certifica rate limiting por IP. `TRUST_PROXY=true` sigue prohibido.

### 6.3 Ejecución real agrupada (fase posterior)

Autorizaciones locales, no variables de Render:

```text
DRINKQUEST_IT_HTTP_E2E_AUTHORIZED=1
DRINKQUEST_IT_E5E6_EXECUTE=1
```

```text
node tools/fase6-3-7e5-e6-http-ws-runner.mjs --live --suite=e5
node tools/fase6-3-7e5-e6-http-ws-runner.mjs --live --suite=e6
```

Orden: health, DTO, auth, permisos, CORS, rate limit observacional, luego E.6. Retirar las autorizaciones al terminar.

Resultados offline de esta fase:

```text
OFFLINE_E5_E6_PREP=PASS
OFFLINE_E5_E6_RUNNER=PASS
```

## 7. GO / NO_GO

| Acción | Veredicto |
|--------|-----------|
| Infraestructura IT-01 + IT-02 para preparar E.5/E.6 | **GO** de preflight |
| Repetir R1–R8 | **NO_GO** |
| Auditoría residual live | **NO_GO** hasta autorización y Shell privado IT-01 |
| HTTP/WS funcionales E.5/E.6 | **NO_GO** en este preflight; **GO** solo con las dos autorizaciones locales |
| Certificar rate limiting por IP | **NO_GO** mientras `TRUST_PROXY_HOPS=0` |
| Confirmar caducidad PostgreSQL IT | **NO_GO** de cierre: API Postgres 403 |
| Cambiar variables Render | **NO_GO** |
| Contratar o ampliar plan | **NO_GO** |

## 8. Restricciones respetadas

Render API solo lectura. Sin producción modificada. Sin backend local. Sin pruebas HTTP/WS funcionales. Sin auditoría residual real. Sin cambio de variables. Sin jobs PENDING. Sin contratación. Sin secretos impresos. Sin commit, push, merge ni deploy.
