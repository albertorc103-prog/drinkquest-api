# Fase 6.3.7E.2.2 — Preparación segura de respaldo y migraciones IT

**Estado:** **CERRADO** — respaldo real IT **PASS** (E.2.2). Migrate **no** ejecutado; continuación en E.2.3 (`docs/FASE6_3_7E2_3_POSTGRESQL_IT_MIGRATION_EXECUTION.md`).  
**Fecha:** 2026-12-08  
**Workspace:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD:** `ce78b797970aedd85980c1366f9e29a11d094631`

---

## 1. Cierre formal E.2.1 (evidencia)

| Ítem | Resultado tercera prevalidación (usuario) |
|------|-------------------------------------------|
| PostgreSQL | 18.7 · 66 tablas · 59 filas `_prisma_migrations` |
| Aplicadas | **58** · fallidas **0** |
| Checksums | 34 `MATCH_GIT_BLOB` · 21 `MATCH_CRLF_FROM_GIT` · 3 `MATCH_TRAILING_CRLF` |
| `checksum_unexplained` / mismatches | **0** / **0** |
| Identidad / TLS / READ ONLY | PASS |
| `VERDICT` | **GO_FOR_MIGRATE_PLANNING** |
| Credenciales | Prisma recargó `DATABASE_URL` desde `.env` y el tooling la eliminó; usuario confirmó limpieza manual |

Actas E.2.1 / E.2.1c / E.2.1d conservadas bajo `docs/`. Tooling preflight preservado.

---

## 2. Identidad IT exclusiva

| Campo | Valor |
|-------|--------|
| Host | `dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com` |
| Database | `drinkquest_integration_test` |
| User | `drinkquest_test` |
| Puerto | `5432` |
| URL sesión | `DRINKQUEST_TEST_DATABASE_URL` (External + `sslmode=require`) |
| Auth **respaldo** | `DRINKQUEST_IT_BACKUP_AUTHORIZED=1` — **solo dump** (no migrate) |
| Auth **migrate** | `DRINKQUEST_IT_WRITE_AUTHORIZED=1` — **solo escritura** (no dump) |

Prohibido: `drinkquest-db`, DB `drinkquest`, fallback `.env` / `DATABASE_URL` productiva.  
**No reutilizar** `WRITE_AUTHORIZED` para dump ni `BACKUP_AUTHORIZED` para migrate.

---

## 3. Respaldo PostgreSQL IT (procedimiento)

### 3.1 Cliente (sin servidor local)

Requiere **solo** binarios cliente compatibles con PG 18: `pg_dump`, `pg_restore`.  
Comprobado en E.2.2a: `C:\Program Files\PostgreSQL\18\bin\` · **GO_CLIENT=YES**.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-2-backup-it.ps1
```

### 3.2 Formato y seguridad del artefacto

| Requisito | Cumplimiento |
|-----------|--------------|
| Esquema + datos + historial Prisma | `pg_dump` completo de la DB (`_prisma_migrations` incluido) |
| Formato restaurable | `-Fc` (custom) + `pg_restore --list` |
| Integridad | SHA-256 + `MANIFEST.json` + `pg_restore_list.txt` |
| Sin credenciales en archivos | PREPARE/MANIFEST sin secretos |
| Fuera del tracking Git | Default: `C:\Users\Beto\Documents\vesper\backups\fase6-3-7e2-2-pg-it-<stamp>\` (padre de `backend/`); `backend/backups/` sigue en `.gitignore` |
| No sobrescribir | Falla si `OutDir` ya tiene contenido |
| Permisos | `icacls` herencia desactivada + grant al usuario actual |
| Auth dump ≠ migrate | `BACKUP_AUTHORIZED` vs `WRITE_AUTHORIZED` |

### 3.3 Dump real — **un solo comando** (E.2.2b; no migrate)

**Problema corregido:** `powershell -File load-it-url.ps1` corre en proceso hijo → el padre ve `Test-Path Env:DRINKQUEST_TEST_DATABASE_URL = False`.

**Solución:** `tools/fase6-3-7e2-2-run-backup-it.ps1` carga URL + preflight + auth backup + dump en el **mismo** proceso (el hijo `backup-it.ps1` **hereda** la URL).

1. Copiar External Database URL de `drinkquest-integration-test` al portapapeles.  
2. Ejecutar:

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-2-run-backup-it.ps1 -ExecuteBackup
```

Salida: `C:\Users\Beto\Documents\vesper\backups\fase6-3-7e2-2-pg-it-<stamp>\`  
(`drinkquest_integration_test.pgdump`, `MANIFEST.json`, `pg_restore_list.txt`)

El runner limpia URL/auth/PGPASSWORD/portapapeles en `finally` (incluso si falla).  
**No** activa `WRITE_AUTHORIZED`. **No** ejecuta migrate.

Offline (sin dump):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-2-run-backup-it.ps1 -OfflineSimulation
```

### 3.4 Cierre real E.2.2 (ejecutado)

| Ítem | Valor |
|------|--------|
| Preflight | `GO_FOR_MIGRATE_PLANNING` · 58 aplicadas · `checksum_unexplained=0` |
| `BACKUP_EXECUTE` / `VALIDATE_BACKUP` / `RUN_BACKUP` | **PASS** |
| `CHILD_URL` | OK |
| WRITE habilitado | **No** |
| Directorio | `C:\Users\Beto\Documents\vesper\backups\fase6-3-7e2-2-pg-it-20261208-133145` |
| Dump | `drinkquest_integration_test.pgdump` · **246076** bytes |
| SHA-256 | `e50ba6e0f9ef83fbccf54930648691cc20e5cae61b9748d93313ef6ca84995bc` |
| `pg_restore_list_lines` | **536** |

**Nota:** respaldo **validado** ≠ restauración **probada**. Continuación migrate: E.2.3.

---

## 4. Análisis SQL de migraciones pendientes

### 4.1 `20261207200000_device_token_session_family`

| Aspecto | Evaluación |
|---------|------------|
| Naturaleza | **Aditiva**: `ADD COLUMN IF NOT EXISTS family_id UUID` + 2 índices |
| Destructivo | No |
| Datos históricos | `family_id` NULL en filas legacy (documentado; sin backfill) |
| Locks | ACCESS EXCLUSIVE breve en `device_tokens` al añadir columna; índices `CREATE INDEX` (no `CONCURRENTLY`) — ventana IT aceptable |
| Fallo parcial | `IF NOT EXISTS` permite reintento; Prisma marca failed si aborta a mitad |

### 4.2 `20261208120000_storage_object_lifecycle_r2`

| Aspecto | Evaluación |
|---------|------------|
| Naturaleza | **Aditiva**: enum lifecycle, `ADD VALUE 'DEFERRED'`, tabla + índices |
| Destructivo | No |
| Backfill | Solo **comentado** en SQL — **fase separada** post-migrate |
| Locks | `CREATE TYPE` / `CREATE TABLE` / `ALTER TYPE … ADD VALUE` — en PG18 ADD VALUE es usable; evita carga concurrente pesada en IT |
| Fallo parcial | Si falla tras CREATE TYPE, Prisma leave failed — **no** `resolve --applied` sin análisis; restaurar desde dump |

Orden: **1)** FCM family · **2)** lifecycle R2.  
**Backfill lifecycle ≠ migrate** (ops posterior con `--dry-run`).

---

## 5. Artefactos tooling E.2.2

| Script | Rol |
|--------|-----|
| `tools/fase6-3-7e2-2-it-guards.mjs` | Identidad, HEAD, drift, SQL analysis, write-auth |
| `tools/fase6-3-7e2-2-backup-it.ps1` | Prepare / dump IT |
| `tools/fase6-3-7e2-2-validate-backup.mjs` | SHA + `pg_restore --list` |
| `tools/fase6-3-7e2-2-migrate-it.ps1` | Runner migrate protegido |
| `tools/fase6-3-7e2-2-postvalidate-it.mjs` | RO post: 60 applied / FCM / R2 |
| `tools/fase6-3-7e2-2-offline-validation.mjs` | Adversarial offline |

### Gates de `migrate-it.ps1` (-ExecuteMigrate)

1. HEAD = `ce78b797…`  
2. Drift WT≡HEAD en las 2 migraciones  
3. SQL no destructivo / sin INSERT activo  
4. `DRINKQUEST_IT_WRITE_AUTHORIZED=1` (**no** basta `BACKUP_AUTHORIZED`)  
5. URL IT pinneada + TLS  
6. `-BackupManifest` con `ok=true` + sha256 (de un dump previo)  
7. Preflight reciente recomendado (`-RunPreflight`)  
8. `DATABASE_URL` = solo IT durante `npx prisma migrate deploy`; limpieza en `finally`

---

## 6. Postvalidación esperada (tras migrate futuro)

| Check | Valor |
|-------|--------|
| `applied_ok_unique` | **60** |
| Pendientes FCM/lifecycle | **0** |
| `failed_unresolved` | **0** |
| `device_tokens.family_id` | presente |
| `storage_object_lifecycles` | presente |
| enum `DEFERRED` | presente |
| Backfill | **no** ejecutado en postvalidate |

```powershell
node tools/fase6-3-7e2-2-postvalidate-it.mjs --offline-guards
# Live (fase autorizada):
# node tools/fase6-3-7e2-2-postvalidate-it.mjs
```

---

## 7. Validaciones offline (esta sesión)

Ejecutar:

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
node tools/fase6-3-7e2-2-offline-validation.mjs
node tools/fase6-3-7e2-2-validate-backup.mjs --offline-fixture
node tools/fase6-3-7e2-2-postvalidate-it.mjs --offline-guards
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-2-backup-it.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-2-migrate-it.ps1
```

Casos adversariales cubiertos: URL prod, sin TLS, dotenv/`DATABASE_URL` ignorada como fuente, write-auth ausente, HEAD incorrecto, dump inválido por tamaño, lista pending fija (2), SQL sin backfill activo.

### Resultados offline E.2.2 / E.2.2a / E.2.2b

| Prueba | Resultado |
|--------|-----------|
| Node + PS E.2.2a | **PASS** |
| `run-backup-it.ps1 -OfflineSimulation` | **OFFLINE_SIMULATION=PASS** |
| Propagación URL padre→hijo | `CHILD_URL=OK` |
| Rechazo prod / sin `-ExecuteBackup` / WRITE≠dump | OK |
| Fugas env tras finally | `LEAK_URL=no` · `LEAK_AUTH=no` |

---

## 8. E.2.2a — Criterio GO/NO-GO del **respaldo** (sin migrate)

### Métricas esperadas tras `-ExecuteDump` (usuario)

| Métrica | Esperado |
|---------|----------|
| Exit code dump | `0` · `BACKUP_EXECUTE=PASS` |
| Archivo | `drinkquest_integration_test.pgdump` |
| `MANIFEST.json` | `ok=true`, `sha256` 64 hex, `bytes` ≫ 64 |
| `pg_restore_list_lines` | ≫ 5; inventario sin error fatal |
| Contenido | Esquema + datos + `_prisma_migrations` |
| Secretos | Ausentes en MANIFEST/PREPARE/logs |
| Auth usada | Solo `BACKUP_AUTHORIZED` |

### GO respaldo

- Preflight IT reciente satisfactorio  
- `BACKUP_EXECUTE=PASS` + manifest válido  
- Identidad pinneada durante dump  
- Credenciales limpiadas  

### NO-GO respaldo

- Fallo dump / list / sha  
- Uso de `WRITE_AUTHORIZED` en lugar de backup auth  
- URL no IT / prod  
- Manifest ausente o `ok≠true`  

**Migrate:** fuera de alcance de E.2.2a; requiere prompt posterior + `WRITE_AUTHORIZED` + manifest.

---

## 9. Restricciones respetadas (E.2.2a)

Sin conexión desde el agente · sin `pg_dump` real en esta sesión · sin migrate/backfill · sin prod/Render/main/Android/web · sin secretos · sin commit/push/deploy.
