# Fase 6.3.3E — Corrección compatibilidad Redis URL (local)

**Rama:** `hotfix/redis-url-compat-fix` (desde `39809bd`)  
**Push / merge / deploy:** **no** — pendiente validación offline del propietario con `REDIS_URL` real.

---

## 1. Causa y solución

### Causa (confirmada por diagnóstico offline real)

- `whatwg_url_ok=false`
- `ioredis_parse_ok=true` con username/password y `ioredis_db_field=22`
- `beea8ee` arrancaba vía fallback `new Redis(urlString, { db: 0 })` (defectuoso para DB)
- `39809bd` lanzaba `redis_url_invalid` al exigir WHATWG

### Solución

1. Sanitizar input (trim, BOM, comillas exteriores).
2. Parsear con contrato **legacy** equivalente a ioredis (`node:url` `parse`, misma semántica que `ioredis/built/utils.parseURL`).
3. Construir **solo** `new Redis({ host, port, username, password, tls?, family?, db: 0 })`.
4. **Nunca** `new Redis(urlString, …)`.
5. Sin `decodeURIComponent` extra (evita doble decode).
6. `rediss` → `tls: {}` (verificación de certificados por defecto; no `rejectUnauthorized: false`).
7. Subscriber intacto: `duplicate({ db: 0 })` + error listener + canal `auth:force_disconnect` + claves `auth:revoked:*` + fail-open.

---

## 2. Archivos

| Archivo | Rol |
|---|---|
| `src/common/redis/redis-url.util.ts` | Fix parseo + cliente |
| `src/common/redis/redis-url.util.spec.ts` | Regresión |
| `tools/redis-url-offline-validate-dist.mjs` | Validación artefacto `dist` + URL real |
| `tools/redis-url-offline-diagnose.mjs` | Diagnóstico estructural (6.3.3D) |
| `tools/redis-url-offline-diagnose.ps1` | Wrapper PowerShell |
| `docs/FASE6_3_3D_REDIS_URL_REGRESSION.md` | Diagnóstico previo |
| `docs/FASE6_3_3E_REDIS_URL_COMPAT_FIX.md` | Este informe |

Sin cambios en migraciones, Stripe, Storage, mail, Android, web, `package.json` deps.

---

## 3. Pruebas unitarias (exactas)

| Bloque | Suites | Tests | Exit |
|---|---|---|---|
| Redis util + access-revocation | 2 | **29** | 0 |
| jest-unit-related (Fase 6.2) | 14 | **103** | 0 |
| auth-session + auth-fase51 | 2 | **23** | 0 |

No sumar bloques solapados como total único (access-revocation está en 1 y 2).

### Build

- `prisma validate` OK  
- `prisma generate` OK  
- **58** migraciones intactas  
- `npm run render:build` OK  
- Artefacto: `dist/common/redis/redis-url.util.js` exporta `parseRedisUrlLikeIoredis`, fuerza `db: 0`

---

## 4. Comando obligatorio para el propietario (URL real)

```powershell
cd C:\Users\Beto\Documents\vesper\backend
# Ya se ejecutó render:build en esta rama; si el working tree cambió, repetir:
npm run render:build

$env:DRINKQUEST_REDIS_URL_DIAG = '<pegar REDIS_URL exacta de Render>'
node tools\redis-url-offline-validate-dist.mjs
Remove-Item Env:DRINKQUEST_REDIS_URL_DIAG
```

**Éxito requerido:**

```text
PRODUCTION_REDIS_URL_COMPATIBILITY=PASS
```

La incidencia **no** se declara resuelta hasta ese PASS con la configuración real.

La herramienta:

- Carga el JS compilado real.
- Compara host/port/user/pass (fingerprints) vs ioredis histórico.
- Verifica TLS / no desactiva certs.
- Verifica `originalDb=22` y `effectiveDb=0`.
- Crea primary + duplicate con `lazyConnect` (sin red).

---

## 5. Commit local

- Rama: `hotfix/redis-url-compat-fix`
- Commit: `077caf94fd7c12394dd7648f744845421dc76d60` (`077caf9`)
- `main` / `origin/main`: siguen en `39809bd`

**No push. No merge a main. No deploy.**

La incidencia **no** se declara resuelta hasta `PRODUCTION_REDIS_URL_COMPATIBILITY=PASS` con la `REDIS_URL` real.
