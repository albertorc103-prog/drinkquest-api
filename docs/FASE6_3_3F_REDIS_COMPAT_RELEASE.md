# Fase 6.3.3F — Integración GitHub hotfix Redis URL compatible

**Acción autorizada:** fast-forward a `main` + `git push origin main`  
**Despliegue Render:** **NO ejecutado** (pendiente autorización explícita).

---

## 1. Evidencia PASS offline (configuración real)

Propietario en rama `hotfix/redis-url-compat-fix` tip `0b1400e`:

- `npm run render:build` OK  
- `node tools/redis-url-offline-validate-dist.mjs` con `REDIS_URL` real de Render (`input_length=116`)

| Check | Resultado |
|---|---|
| parser_accepts_url | PASS |
| host/port/username/password preserved | PASS |
| tls_enabled_for_rediss | PASS |
| tls_cert_verification_not_disabled | PASS |
| historical_db_field / parsed_original_db | **22** / **22** |
| original_db_is_22 | PASS |
| effective_db_is_0 | PASS |
| primary + duplicate `db=0` + error listeners | PASS |
| no_network_commands_issued | PASS |

**`PRODUCTION_REDIS_URL_COMPATIBILITY=PASS`**

Sin conexiones de red ni secretos impresos.

---

## 2. Estado Git previo

| Ref | SHA |
|---|---|
| `main` / `origin/main` | `39809bd` |
| Hotfix tip validado | `0b1400e` |
| Commit funcional | `077caf9` |
| Working tree | limpio |
| Backup local | `backup/39809bd-pre-redis-compat` → `39809bd` |
| Diff migraciones | vacío (58 intactas) |
| Secretos en diff | ninguno |

Runtime en tip validado = `077caf9` (docs `0b1400e` no cambian runtime). Sin commits funcionales posteriores a la validación offline.

---

## 3. Pruebas finales (pre-merge, tip `0b1400e`)

| Bloque | Suites | Tests | Exit |
|---|---|---|---|
| Redis util + access-revocation | 2 | **29** | 0 |
| jest-unit-related (Fase 6.2) | 14 | **103** | 0 |
| auth-session + auth-fase51 | 2 | **23** | 0 |

No sumar bloques solapados.

| Build | Resultado |
|---|---|
| `prisma validate` / `generate` | OK |
| Migraciones | **58** OK |
| `npm run render:build` | OK |
| Artefacto | `dist/common/redis/redis-url.util.js` con `parseRedisUrlLikeIoredis` + `db: 0` |

---

## 4. Fast-forward y push

```text
git merge --ff-only hotfix/redis-url-compat-fix
# 39809bd..0b1400e (más commit docs 6.3.3F si aplica)
git push origin main
```

Sin force push.

Tras el push del hotfix+informe:

- Integración FF hasta `81050f9` (informe 6.3.3F).  
- Commit docs posterior con SHA definitivo: ver tip actual.

**Runtime del fix:** `077caf9`. **Tip validado offline:** `0b1400e`.  
**Candidato Manual Deploy:** tip actual de `origin/main` (docs-only encima de `81050f9`; mismo runtime que `077caf9`).  
Confirmar siempre con: `git ls-remote origin refs/heads/main`.

---

## 5. Deuda técnica DEP0169

Node advierte **`DEP0169`**: `url.parse()` no estandarizado.

| Hecho | Detalle |
|---|---|
| Uso | Solo `parseRedisUrlLikeIoredis` en `src/common/redis/redis-url.util.ts` |
| Entrada | Exclusivamente `REDIS_URL` / host-port de **configuración de entorno** (`redis.module` → ConfigService) |
| No usa | Body HTTP, query de clientes, formularios ni input de usuario final |
| Motivo | Compatibilidad con contrato ioredis legacy (misma base que `ioredis/built/utils.parseURL`) |
| Política | **No** silenciar la warning; **no** ampliar el parser a otras superficies |
| Seguimiento | Sustituir a medio plazo por parseo propio estricto o API estable sin ampliar alcance ahora |

---

## 6. Riesgos residuales

1. Live Render puede seguir en commit anterior hasta Manual Deploy → `redis_url_invalid` puede persistir en prod hasta entonces.  
2. `REDIS_URL` puede seguir reportando índice lógico 22; el código fuerza `db: 0` (no modificar env en este release).  
3. Fail-open de denylist sin cambio de política.  
4. Health HTTP ≠ subscriber OK.  
5. DEP0169 seguirá apareciendo en logs/arranke Node (esperado, no bloqueante).

---

## 7. Plan de validación post-deploy manual (cuando se autorice)

No ejecutar ahora.

1. Confirmar commit **Live** = tip publicado de esta fase.  
2. Logs: **cero** `redis_url_invalid`, **cero** `Selected DB: 22`, **cero** `[ioredis] Unhandled error event`.  
3. Nest arranque completo (Brevo/FCM/rutas como baseline).  
4. Health: `https://drinkquest-api.onrender.com/api/v1/health` y `https://api.drinkquest.app/api/v1/health` → `redis: ok`.  
5. Conectividad Redis efectiva (health + ausencia de errores client).  
6. Subscriber: sin `access_revocation_subscriber_error` / `subscribe_failed` recurrentes; prueba controlada con **cuenta ficticia** (revoke + WS disconnect).  
7. Login + refresh.  
8. Presencia / chat.  
9. Revocación JWT inmediata (ficticia).  
10. RO PostgreSQL: 58 aplicadas, 0 pending, checksum OK, 66 tablas, 6 demos despublicadas.  

**No cerrar la incidencia solo con PASS offline o health HTTP.**

---

## 8. Confirmación: no hubo despliegue

- Sin Manual Deploy / hooks / restart.  
- Sin cambios de `REDIS_URL` u otras env.  
- Sin FLUSH / delete keys / PG / migrate / seed.  
- Sin Android / web / `NEXT_PUBLIC_API_BASE_URL`.
