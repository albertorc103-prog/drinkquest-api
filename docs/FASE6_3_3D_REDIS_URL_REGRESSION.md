# Fase 6.3.3D — Diagnóstico regresión `redis_url_invalid`

**Estado:** solo diagnóstico (sin fix implementado, sin push, sin deploy).  
**Rama de trabajo local:** `hotfix/redis-url-compat-diag` (main no modificado en tip remoto).  
**Live fallido:** tip `39809bd`. **Live previo OK boot:** `beea8ee`.

---

## 1. Condición exacta que lanza `redis_url_invalid`

En `39809bd` (`src/common/redis/redis-url.util.ts`):

```ts
const normalized = normalizeRedisUrl(rawUrl);
try {
  parsed = new URL(normalized);
} catch {
  throw new Error('redis_url_invalid');
}
```

`createRedisClient` **ya no** envuelve esto en try/catch: cualquier fallo tumba Nest en el `ExceptionHandler`.

Se alcanza cuando el valor (tras `normalizeRedisUrl`) **sigue siendo inválido para el constructor WHATWG `URL`**.

---

## 2. Diferencia vs `beea8ee` (reproducida)

| | `beea8ee` | `39809bd` |
|---|---|---|
| Si `new URL(...)` falla en options | `catch` → `new Redis(normalizeRedisUrl(url), { db: 0 })` | **throw** `redis_url_invalid` → exit 1 |
| Parser opciones | WHATWG `URL` | WHATWG `URL` (igual) |
| Aceptación final | ioredis `parseURL` (legacy `url.parse`) vía fallback string | Solo WHATWG |
| Riesgo DB 22 | Fallback string + `defaults()` podía conservar db del path | Evitado (pero rompe boot) |

**Conclusión causal (reproducida con fixtures, sin afirmar el literal de prod):**  
Formatos que **ioredis acepta** y **WHATWG rechaza** arrancaban en `beea8ee` (fallback) y **crashean** en `39809bd`.

Fixtures con `REGRESSION=true` y error `redis_url_invalid`:

- Password con `/`, `#`, `?` sin percent-encoding  
- URL envuelta en comillas simples/dobles  
- Variante Render-like con `/` en password + `/22`

Fixture adicional (error distinto `redis_url_missing_host`): URL sin esquema `redis(s)://`.

El mensaje de producción es específicamente **`redis_url_invalid`** → encaja con rechazo WHATWG post-normalize (p. ej. credencial con carácter reservado o comillas), no con el caso `missing_host`.

---

## 3. Por qué las pruebas no lo detectaron

Las specs de `redis-url.util.spec.ts` usaron solo URLs **válidas para WHATWG** (`TOKEN`, `p%40ss%2Fword`, etc.).  
No hubo fixture de password con `/` `#` `?` crudos, ni comillas exteriores, ni assert de “no lanzar `redis_url_invalid` cuando ioredis parsea”.  
El cambio de “fallback silencioso” → “fail-fast” no tuvo prueba de compatibilidad con el contrato histórico de ioredis.

---

## 4. Herramienta offline (para el propietario)

```powershell
cd C:\Users\Beto\Documents\vesper\backend

# Opción A
$env:DRINKQUEST_REDIS_URL_DIAG = '<pegar valor Render>'
node tools\redis-url-offline-diagnose.mjs
Remove-Item Env:DRINKQUEST_REDIS_URL_DIAG

# Opción B (prompt SecureString)
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\redis-url-offline-diagnose.ps1
```

Reporta solo: longitudes, ws/BOM/comillas, esquema, db lógico, validez WHATWG vs ioredis, path beea8ee vs error 39809bd.  
**No** imprime URL/credenciales. **No** conecta a Redis.

Probe local de regresión (sintético): `tools/_tmp-redis-url-regression-probe.mjs`.

---

## 5. Propuesta de corrección (pendiente de autorización)

1. Parsear con **ioredis `parseURL`** (o equivalente legacy) para host/port/username/password.  
2. Construir **siempre** `new Redis({ ... , db: 0, tls? })` — nunca `new Redis(urlString, …)`.  
3. Strip BOM + comillas exteriores antes de parsear.  
4. Si path/query traen índice ≠ 0 → forzar `db: 0` (no SELECT 22).  
5. Conservar `attachRedisErrorHandler` + `duplicateRedisClient` / subscriber listeners.  
6. Si ambos parsers fallan → error estructurado **sin** tumbar solo por WHATWG si ioredis extrajo host.  
7. No reintroducir el fallback defectuoso `new Redis(url, { db: 0 })`.

---

## 6. Pruebas de regresión requeridas

- Password con `/`, `#`, `?`, `@` extra (casos ioredis).  
- Percent-encoding válido e inválido.  
- Comillas exteriores y BOM.  
- `redis://` / `rediss://` + `/22` + `?db=22` → `options.db === 0`.  
- Assert: **nunca** construir con string URL (spy o inspección de options).  
- beea8ee-accepted / 39809bd-rejected fixtures deben PASS con el fix.  
- Subscriber: error listener + `db === 0`.  
- Boot: `createRedisClient` no lanza `redis_url_invalid` en esos fixtures.

---

## 7. Plan de recuperación / despliegue (cuando se autorice)

1. Implementar fix en rama hotfix (no main hasta OK).  
2. Validar suites + `render:build`.  
3. Push + Manual Deploy (Auto-Deploy Off).  
4. **No** cambiar `REDIS_URL` en el primer redeploy.  
5. Logs: ausencia de `redis_url_invalid` y de `Selected DB: 22`.  
6. Health `redis: ok` + vigilar `access_revocation_subscriber_*`.  
7. Si hace falta, higiene opcional posterior: percent-encode password / quitar `/22` (no bloqueante si el código es robusto).

**Rollback inmediato disponible:** redeploy Manual de `beea8ee` (boot OK previo; reaparece ruido SELECT 22 / Unhandled en subscriber).
