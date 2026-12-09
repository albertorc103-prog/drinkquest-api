# Fase 6.3.7E.4.3 / E.4.3a–d — Preparación de pruebas Redis IT

**Estado:** PREPARACIÓN + offline PASS (identidad + init + min-diag + R4 semántica E.4.3d). Sin Redis/PG en este prompt.  
**Fecha:** 2026-12-09  
**Workspace:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD:** `ce78b797970aedd85980c1366f9e29a11d094631`

---

## 1. Cierre E.4.2 (aprovisionamiento Redis IT)

Confirmado por propietario (manual):

| Ítem | Valor |
|------|-------|
| Service | `drinkquest-redis-integration-test` |
| Región | Ohio |
| Runtime | Valkey 8.1.10 |
| Plan | Free (25 MB RAM, 50 conexiones) |
| `maxmemory-policy` | `noeviction` |
| Persistencia | Off |
| Auth interna | Habilitada |
| Externo | URL externa; IP `/32` |
| Hostname externo (regional) | `ohio-keyvalue.render.com` |
| Costo adicional | `$0` |

**Límite:** el hostname regional **no** aísla por sí solo frente a otras instancias en el mismo endpoint.

---

## 2. Identidad estricta Redis IT (E.4.3a)

Formato externo Render Key Value:

```text
rediss://red-<ServiceID>:PASSWORD@ohio-keyvalue.render.com:6379
```

| Requisito | Regla |
|-----------|--------|
| Protocolo | Solo `rediss://` |
| Hostname | Exacto `ohio-keyvalue.render.com` |
| Username | Service ID `red-…` (identifica la instancia) |
| Expected Service ID | Confirmado **independientemente** en Render (dashboard del servicio), **no** tomado como verdad desde la URL validada |
| Password | Obligatorio |
| Puerto | `6379` |
| DB | Solo `0` (rechazo path/query ≠ 0) |
| TLS | `rejectUnauthorized: true` (validación de certificado) |
| `default` username | **NO_GO** (formato ambiguo en host regional compartido) |
| Otro Service ID mismo host | Rechazo |

Módulo: `tools/fase6-3-7e4-3-redis-it-identity.mjs`  
Aplicado en harness y worker **antes** de cualquier conexión Redis.

---

## 3. Alcance E.4.3 (R1–R8)

| ID | Caso |
|----|------|
| R1 | Conectividad, autenticación, TLS |
| R2 | Rate limiting HTTP distribuido (Lua `INCREMENT_LUA`) |
| R3 | Rate limiting WS distribuido (Lua `CONSUME_LUA`) |
| R4 | Atomicidad Lua + concurrencia multi-cliente |
| R5 | TTL y expiración de bloqueo |
| R6 | Fail-closed y fallback ante outage controlada |
| R7 | Presence TTL |
| R8 | Denylist + Pub/Sub entre dos procesos Node |

Separación: E.4.3 = componentes Redis; E.5/E.6 = E2E HTTP/WS cloud.

---

## 4. Aislamiento y seguridad

| Control | Implementación |
|---------|----------------|
| Solo Redis IT | URL desde portapapeles → `DRINKQUEST_REDIS_IT_URL` |
| Host + Service ID | `--expected-host` + `--expected-service-id` obligatorios |
| Anti-prod | rechazo `redis://`, host no pinneado, patrones prod |
| Sin `.env` / `REDIS_URL` | sin fallback; `REDIS_URL` se limpia |
| Namespace | `dq:e4it:{runId}` + claves controladas |
| Cleanup | solo claves propias; prohibido `FLUSHDB/FLUSHALL` |
| Workers | mismo guard de identidad antes de conectar |
| Logs | sin passwords ni URLs completas; fingerprint de Service ID |
| Supervisor | E.3.5a (`Invoke-SupervisedNode`) |

---

## 5. E.4.3b — Corrección de inicialización (carrera ready)

### 5.1 Primera ejecución real (evidencia)

| Campo | Valor |
|-------|--------|
| IDENTITY_PASS | sí |
| Host | `ohio-keyvalue.render.com` |
| Service ID | `red-dcc7blei0phs738lpip0` |
| DB | 0 |
| run_id | `2f386dee` |
| Error | `Stream isn't writeable and enableOfflineQueue options is false` |
| Outcome | `EXIT_NONZERO` exit=1 (sin timeout) |
| Limpieza credenciales | correcta |

### 5.2 Causa identificada

**Condición de carrera de inicialización** (no TLS/auth/ACL/red):

1. `new Redis(...)` sin `lazyConnect: true` inicia handshake TLS en background.  
2. El harness ejecutaba `ping()` de inmediato.  
3. Con `enableOfflineQueue: false`, ioredis rechaza comandos si el stream aún no es escribible.  
4. Categoría: `init_race_before_ready` (distinta de `tls` / `auth` / `acl` / `network` / `timeout`).

### 5.3 Corrección

- `lazyConnect: true` + `await ensureRedisReady()` antes de cualquier comando (harness y workers).  
- Timeout de conexión acotado (`DEFAULT_CONNECT_TIMEOUT_MS=10000`).  
- Diagnóstico sanitizado vía `classifyRedisInitError` (sin secretos/URLs).  
- `enableOfflineQueue` permanece `false`.  
- TLS `rejectUnauthorized: true`, Service ID, DB 0 y guards anti-prod intactos.

### 5.4 Residuales run_id=`2f386dee`

El fallo ocurrió en el **primer** `ping` (R1), **antes** de cualquier `SET`/`EVAL`/`SADD`/`PUBLISH` del harness.  
**Conclusión:** no se esperan claves residuales de ese run.  
Comprobación posterior limitada (cuando se autorice conexión; **sin** FLUSH global):

```text
SCAN MATCH dq:e4it:2f386dee:*
SCAN MATCH online:*2f386dee*
SCAN MATCH auth:revoked_sid:2f386dee
```

(Las claves de throttle/WS usan digests; sin writes previos no hay digest que limpiar.)

---

## 6. E.4.3c — Diagnóstico de conexión (post `ECONNRESET`)

### 6.1 Ejecución real run_id=`40235c44`

| Campo | Valor |
|-------|--------|
| IDENTITY_PASS | sí |
| Error | `redis_network: redis_network: read ECONNRESET` (doble prefijo = bug de clasificación) |
| Manual DNS/TCP | PASS |
| Manual TLS (`node:tls`, `servername` explícito, `rejectUnauthorized=true`) | **TLS_PASS** TLSv1.3 authorized=true |
| Allowlist IP | coincide |

### 6.2 Comparación ioredis vs sonda TLS manual

| Aspecto | Sonda manual | Harness previo (E.4.3b) |
|---------|--------------|-------------------------|
| SNI `servername` | **Explícito** (= host) | **Ausente** (`tls: { rejectUnauthorized: true }`) |
| Capa | Solo TLS | TLS + AUTH Redis + readyCheck + PING |
| `enableOfflineQueue` | n/a | `false` |
| `lazyConnect` / ready | n/a | `true` + `ensureRedisReady` |

ioredis (`StandaloneConnector`) hace `Object.assign(connOpts, options.tls)` y llama `tls.connect`. Sin `servername` en `tls`, el SNI depende del auto-fill de Node (no alineado con la sonda que lo fijó explícitamente).

### 6.3 Causa / hipótesis (sin asumir definitiva)

| ID | Hipótesis | Evidencia actual |
|----|-----------|------------------|
| H1 | Falta `servername`/SNI explícito en opciones ioredis | **Defecto verificable** vs TLS_PASS manual → **corregido** en tooling |
| H2 | Cierre post-TLS en handshake Redis (AUTH / ACL) | Compatible con ECONNRESET; TLS manual no prueba AUTH |
| H3 | `enableReadyCheck` (INFO) rechazado → reset | Pendiente; min-diag admite `-DisableReadyCheck` |
| H4 | Ruido de reconexión / doble clasificación | Doble prefijo **corregido**; `retryStrategy: () => null` |

**No se declara causa única de ECONNRESET sin corrida del min-diag live.**

### 6.4 Corrección aplicada (offline)

- `tls.servername = host` obligatorio en harness/workers.  
- Clasificación sin doble prefijo.  
- `retryStrategy: () => null` (fallo rápido, sin reintentos que ocultan el error).  
- Diagnóstico mínimo por etapas (sin escrituras).

---

## 7. E.4.3d — Diagnóstico atomicidad R4

### 7.1 Ejecución real run_id=`0485e66e`

| Campo | Valor |
|-------|--------|
| R1–R3 | PASS |
| R4 | `FAIL: r4_atomicity_fail` |
| R5–R8 | no ejecutadas |
| cleanup | `cleanup_keys_deleted=5` |
| Outcome | EXIT_NONZERO exit=1 |

### 7.2 Condición que generaba el FAIL

Aserción histórica del harness:

```text
hitsFinal !== 40 || blocked < 1  →  r4_atomicity_fail
```

Con Lua **productiva** (`INCREMENT_LUA` en `redis-throttler.storage.ts`):

1. Ops 1..limit (10): `INCR`, `blocked=0`.  
2. Op 11: `INCR` → `hits>limit` → SET block, `blocked=1`.  
3. Ops 12..40: early-return por `blockTtl>0` → **sin INCR**, `blocked=1`.

Por tanto, con ventana no expirada: **`hitsFinal = 11`**, no 40; **`blocked = 30`**, **`allowed = 10`**.

La aserción `hitsFinal === 40` contradice la semántica productiva. **Defecto del harness**, no evidencia de fallo Lua productivo.

### 7.3 Otros hallazgos R4

| Tema | Hallazgo |
|------|----------|
| Ops / límite | 40 ops, limit=10 |
| Procesos | 2 clientes ioredis **mismo PID** (no workers multi-PID; multi-PID = R8) |
| HTTP vs WS | HTTP `INCREMENT` bloquea sin seguir incrementando; WS `CONSUME` no consume al límite |
| TTL 4000 ms | Riesgo de interferencia en remoto Free; R4 usa ahora TTL/block 120s (R5 cubre TTL) |
| Lua usada | Ahora se **carga desde fuentes TS productivas** (fingerprint en logs) |

### 7.4 Residuales `0485e66e` / cleanup=5

Claves trackeadas al fallar R4: R2 `:h+:b` (2) + R3 WS (1) + R4 `:h+:b` (2) = **5**.  
`cleanup_keys_deleted=5` cubre ese conjunto. R5–R8 no crearon claves.  
**Residual esperado: ninguno** si el DEL de cleanup completó.

Auditoría posterior limitada (sin FLUSH), recomputando digests:

```text
throttler R2: sha256("auth|{runId}:tracker").slice(0,40) → dq:thrtl:v1:{d}:h|:b
WS R3: sha256("u:{runId}|typing").slice(0,40) → dq:wsrl:v1:{d}
R4: sha256("chat|{runId}:concurrency").slice(0,40) → dq:thrtl:v1:{d}:h|:b
```

### 7.5 Corrección harness

- Expectativas R4 = semántica productiva (`hits=limit+1`, `allowed=limit`, `blocked=ops-limit`).  
- Diagnóstico sanitizado: ops, allowed/blocked, hits expected/observed, pttl, eval_errors, PID.  
- TTL R4 largo; R5 sigue con TTL corto.  
- R6: claves `x:h/x:b` añadidas a cleanup.  
- Sin relajar atomicidad; sin tocar código productivo.

---

## 8. Entregables

| Archivo | Rol |
|---------|-----|
| `tools/fase6-3-7e4-3-redis-it-identity.mjs` | Guard identidad |
| `tools/fase6-3-7e4-3-redis-it-connect.mjs` | Conexión/SNI/ready |
| `tools/fase6-3-7e4-3-redis-it-lua.mjs` | Carga Lua productiva + R4 análisis (E.4.3d) |
| `tools/fase6-3-7e4-3-redis-it-harness.mjs` | Harness R1–R8 |
| `tools/fase6-3-7e4-3-redis-worker.mjs` | Worker R8 |
| `tools/fase6-3-7e4-3-redis-it-min-diagnose.mjs` | Min-diag |
| `tools/fase6-3-7e4-3-run-redis-it-tests.ps1` | Runner R1–R8 |
| `tools/fase6-3-7e4-3-run-redis-it-min-diagnose.ps1` | Runner min-diag |
| `docs/FASE6_3_7E4_3_REDIS_IT_TEST_PREPARATION.md` | Esta acta |

---

## 9. Validación offline (PASS)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e4-3-run-redis-it-tests.ps1 -OfflineSimulation
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e4-3-run-redis-it-min-diagnose.ps1 -OfflineSimulation
```

Incluye: identidad, init/ready, SNI, R4 semántica adversaria (hits≠ops cuando bloquea), revisión estática R5–R8, gates. Sin Redis/PG.

---

## 10. Procedimiento seguro: confirmar Service ID

1. Abrir Render Dashboard → servicio **Key Value** `drinkquest-redis-integration-test` (Ohio).  
2. Anotar el **Service ID** visible en la página del servicio / Connect (formato `red-…`).  
3. En **Connect**, copiar la **External Key Value URL** al portapapeles (solo cuando se autorice).  
4. Verificar: username de la URL = Service ID del paso 2.  
5. Pasar ese ID como `-ExpectedRedisServiceId`.

Si no hay username `red-…` identificable → **NO_GO**.

---

## 11. Comando único — diagnóstico mínimo real (autorizado)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
# Copiar External URL IT al portapapeles, luego:
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e4-3-run-redis-it-min-diagnose.ps1 `
  -ExecuteMinDiagnose `
  -ExpectedRedisHost ohio-keyvalue.render.com `
  -ExpectedRedisServiceId red-dcc7blei0phs738lpip0
```

Comparación opcional (H3 readyCheck): añadir `-DisableReadyCheck`.

Etapas esperadas: `IDENTITY` → `TCP` → `TLS_SNI` → `REDIS_AUTH_READY` → `PING` → `DISCONNECT`.

---

## 12. Comando definitivo R1–R8 (tras GO)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e4-3-run-redis-it-tests.ps1 `
  -ExecuteRedisTests `
  -ExpectedRedisHost ohio-keyvalue.render.com `
  -ExpectedRedisServiceId red-dcc7blei0phs738lpip0
```

---

## 13. GO / NO_GO para reanudar R1–R8

### GO

- Min-diag live PASS (TLS_SNI + AUTH_READY + PING).  
- Harness R4 con expectativas productivas (E.4.3d).  
- Host + Service ID + URL `rediss://` alineados.  
- Aprobación explícita.

### NO_GO

- Fallo AUTH/TLS sin resolución.  
- Relajar aserciones R4 a `hits===ops` (incorrecto).  
- Desactivar TLS / habilitar offlineQueue / FLUSH / prod credentials.

---

## 14. Restricciones respetadas

Sin alterar Render · sin conectar Redis/PG en este prompt · sin pruebas reales aquí · sin backend local · sin cambios productivos · sin secretos · sin commit/push/deploy · sin FLUSHDB/FLUSHALL.
