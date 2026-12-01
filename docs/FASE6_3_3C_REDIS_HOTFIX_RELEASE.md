# Fase 6.3.3C — Integración y publicación GitHub del hotfix Redis

**Fecha:** 2026-12-01  
**Acción autorizada:** merge FF + `git push origin main`  
**Despliegue Render:** **NO ejecutado** (pendiente autorización explícita).

---

## 1. Estado Git previo

| Ref | SHA |
|---|---|
| Producción Live (Render) | `beea8ee` (sin redeploy en esta fase) |
| `main` / `origin/main` (antes) | `beea8eee188d5b5d557cbd141244a6f4b814224d` |
| `hotfix/redis-db-zero` tip | `cf82a6ee97ebe8f56abfce8bf03e5aa68a8447e7` |
| Commit funcional | `2a2d4be` |
| Working tree | limpio |
| Auto-Deploy Render | Off |

**Backup local:** `backup/beea8ee-pre-redis-hotfix` → `beea8ee`.

**Diff `beea8ee..hotfix` (7 archivos):** solo Redis util/module, access-revocation (+ specs), `auth-fase51.spec` stub, docs 6.3.3B.  
**`prisma/migrations/`:** sin cambios (58 idénticas).  
**Secretos / backups versionados:** ninguno en el diff.

---

## 2. Resultado de pruebas finales (sin sumar duplicados)

### A) Redis + revocación (foco hotfix)

| Suites | Tests | Exit |
|---|---|---|
| 2 | 21 | 0 |

Archivos: `redis-url.util.spec.ts`, `access-revocation.service.spec.ts`.

### B) Suite unitaria Fase 6.2 (`tools/jest-unit-related.mjs`)

Incluye eliminación, commercial leads, subscriptions/cancellation, storage-deletion, cors, storage-key, access-revocation, jwt.strategy (**sin** `*.integration.spec.ts`).

| Suites | Tests | Exit |
|---|---|---|
| 14 | 103 | 0 |

### C) Auth sesión / FASE 5.1 + redis-url (complemento; redis-url ya contado en A)

| Suites | Tests | Exit |
|---|---|---|
| 3 | 35 | 0 |

Archivos: `auth-session.spec.ts`, `auth-fase51.spec.ts`, `redis-url.util.spec.ts`.

### Totales únicos (sin doble conteo)

Unión de suites relevantes a esta release:

| Bloque | Suites únicas | Tests únicos (aprox. método) |
|---|---|---|
| jest-unit-related (B) | 14 | 103 |
| + auth-session + auth-fase51 (no en B) | +2 | + (35 − tests de redis-url) |
| + redis-url (en A y C; no en B) | +1 | ya en A (12 tests redis-url dentro de los 21) |

**Reporte operativo sin sumar corridas solapadas:**

1. **jest-unit-related:** **14 suites / 103 tests PASS** (cobertura eliminación/leads/subs/revocación JWT del patrón 6.2).  
2. **Redis hotfix dedicado:** **2 suites / 21 tests PASS** (incluye overlap de `access-revocation` con B).  
3. **Auth sesión + FASE 5.1:** **2 suites** adicionales PASS (`auth-session`, `auth-fase51`; redis-url no se vuelve a sumar).

**No se suma 21+103+35** como total único.

### Build / Prisma

| Paso | Resultado |
|---|---|
| `prisma validate` | OK |
| `prisma generate` | OK |
| Migraciones locales | **58** OK (`migrate:check`) |
| `npm run render:build` | OK |
| Artefactos | `dist/main.js`, `dist/common/redis/redis-url.util.js` (`db: 0`, `duplicateRedisClient`), `dist-seed` presentes |
| Deps nuevas | Ninguna |

Sin conexión a PostgreSQL ni Redis de producción.

---

## 3. Fast-forward

```text
git merge --ff-only hotfix/redis-db-zero
Updating beea8ee..cf82a6e
Fast-forward
```

**Exit 0.** HEAD local = `cf82a6e`.

---

## 4. Push

```text
git push origin main
beea8ee..cf82a6e  main -> main
```

**Sin force push.**

`git ls-remote origin refs/heads/main` (tras push del hotfix FF) →  
`cf82a6ee97ebe8f56abfce8bf03e5aa68a8447e7` (`cf82a6e`)

**Tip funcional hotfix:** `cf82a6e` (docs 6.3.3B) · fix `2a2d4be`.  
Los commits posteriores de solo documentación de esta fase 6.3.3C no cambian runtime; el tip exacto de `origin/main` se confirma con `git ls-remote` al cerrar la fase.

---

## 5. Migraciones

**58** archivos `migration.sql` idénticos a `beea8ee`. Historial Prisma no modificado en este push.

---

## 6. Plan de validación funcional post-deploy manual (cuando se autorice)

**No ejecutar ahora.** Tras Manual Deploy del tip `cf82a6e`:

1. **Health**  
   - `https://drinkquest-api.onrender.com/api/v1/health`  
   - `https://api.drinkquest.app/api/v1/health` (si DNS activo)  
   - Esperar `redis: ok` (cliente **principal**).  
   - Health OK **≠** subscriber OK.

2. **Redis principal**  
   - Logs: ausencia de `Selected DB: 22` y de `[ioredis] Unhandled error event`.  
   - Opcional: evento estructurado `redis_client_error` solo si hay fallos reales (sin credenciales).

3. **Subscriber `auth:force_disconnect`**  
   - Tras boot: sin `access_revocation_subscribe_failed` / `access_revocation_subscriber_error` recurrentes.  
   - Prueba controlada (cuenta **ficticia**): forzar revoke/disconnect y confirmar corte WS en otra sesión.

4. **Auth**  
   - Login + refresh (cuentas reales de smoke no destructivo o ficticias).

5. **Presencia / chat**  
   - Online/offline coherente; sin errores Redis en gateway.

6. **Revocación JWT inmediata**  
   - Con cuenta ficticia: `markRevoked` path (delete de prueba) → access denegado; refresh family revocada en PG.

7. **WebSockets**  
   - Desconexión tras force-disconnect / delete ficticio.

8. **PostgreSQL RO** (`tools/fase6-3-production-migrations-readonly.mjs`)  
   - 58 aplicadas, 0 pending, 0 checksum mismatch, 0 failed unresolved, 66 tablas public.  
   - Magazine: 6 demos despublicadas (`magazine_preview_count=0`).  
   - Conservación historial `_prisma_migrations`.

9. **Restricciones en validación**  
   - Solo cuentas ficticias para flujos destructivos.  
   - No FLUSH, no borrar claves, no tocar `REDIS_URL`, no migrate/seed.

---

## 7. Riesgos residuales

1. Live sigue en `beea8ee` hasta Manual Deploy → el error SELECT 22 puede persistir en prod hasta entonces.  
2. `REDIS_URL` puede conservar `/22`; el código nuevo debe ignorarlo (verificar en logs post-deploy).  
3. Fail-open denylist sin cambio de política.  
4. Health no cubre el subscriber.  
5. Auto-Deploy Off: no hay redeploy accidental por este push (confirmado operativo; no se disparó deploy desde esta fase).

---

## 8. Confirmación: no hubo despliegue

- No Manual Deploy.  
- No Deploy Hooks.  
- No restart Render.  
- No cambios de env / `REDIS_URL`.  
- No FLUSH / delete keys.  
- No PostgreSQL / migrate / seed.  
- No Android / web / `NEXT_PUBLIC_API_BASE_URL`.

**Siguiente paso:** autorización explícita para Manual Deploy del tip `origin/main` post-6.3.3C (runtime = hotfix Redis).
