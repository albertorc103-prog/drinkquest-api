# Fase 6.3.7E.2.1 — Prevalidación PostgreSQL IT

**Estado:** **E.2.1 CERRADA** — 3ª prevalidación IT: `GO_FOR_MIGRATE_PLANNING` (34 GIT · 21 CRLF_FROM_GIT · 3 TRAILING_CRLF · unexplained=0). Continuación: E.2.2 preparación dump/migrate (sin ejecutar aún).  
**Fecha:** 2026-12-08  
**Workspace:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD:** `ce78b797970aedd85980c1366f9e29a11d094631`

---

## 1. Contexto confirmado (usuario / Render)

| Campo | Valor confirmado visualmente |
|-------|------------------------------|
| Servicio Render | `drinkquest-integration-test` |
| Status | Available |
| Motor | PostgreSQL 18 |
| Región | Ohio |
| Plan | Free |
| Almacenamiento | 1 GB (≈7.11 % usado) |
| Expiración | **2026-12-30** |

Autorización de esta fase: **solo preparación de prevalidación** (inventario + scripts + instrucciones).  
**No** migraciones, **no** backfill, **no** backend local, **no** otros servicios.

---

## 2. Identidad pinneada y aislamiento

Fuente canónica: `tools/db-url-identity.mjs` (Fase 6.2).

| Ítem | Valor esperado |
|------|----------------|
| Database | `drinkquest_integration_test` |
| Usuario | `drinkquest_test` |
| Host | `dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com` |
| Variable de sesión | `DRINKQUEST_TEST_DATABASE_URL` (External + TLS) |

### Rechazos obligatorios

- Cualquier host/DB con patrón `drinkquest-db` / prod.
- `DATABASE_URL` de producción o `.env` (el preflight **ignora** `DATABASE_URL`).
- `sslmode` ausente / `disable` / `allow`.
- `NODE_ENV=production`.
- Escrituras: la sesión DB se abre en **`SET TRANSACTION READ ONLY`**.

### Herramientas reutilizadas / nuevas

| Artefacto | Rol |
|-----------|-----|
| `tools/db-url-identity.mjs` | Host/DB/user pinneados + anti-prod |
| `tools/verify-integration-database-identity.mjs` | Verificación identidad IT (Fase 6.2; compatible) |
| `tools/guard-integration-database.mjs` | Guard runners IT (Fase 6.2) |
| `tools/fase6-2-check-migrate-status.mjs` | Assert aplicadas ≥58 / sin fallidas |
| `tools/fase6-3-7e2-1-postgresql-it-preflight.mjs` | Preflight E.2.1 (+ `--identity-preview`, `--offline-synthetic-flow`) |
| `tools/fase6-3-7e2-1-load-it-url.ps1` | Carga portapapeles → llama módulo real en `tools/` (sin `%TEMP%`) |

Referencias históricas: `docs/FASE6_2_POSTGRES_INTEGRATION.md` (58 migraciones aplicadas al cierre 6.2).

---

## 3. Qué comprobará el preflight (cuando haya URL)

Solo lectura. Salida tipada sin secretos:

1. **Identidad real:** `current_database()`, `current_user`, `server_version`, host/user de URL.  
2. **TLS:** `sslmode=require|verify-full`.  
3. **Transacción READ ONLY** (`transaction_read_only=on`).  
4. **Migraciones aplicadas:** conteo único esperado **58** (baseline 6.2).  
5. **Checksums (E.2.1d):** SHA-256 **completo** (64 hex) vs variantes derivadas del **blob Git**:
   - `MATCH_GIT_BLOB` · `MATCH_TRAILING_CRLF` (solo LF final→CRLF) · `MATCH_CRLF_FROM_GIT` · `MATCH_BOM_GIT`
   - `MATCH_WT` / LF / CRLF-from-WT **solo si** SQL LF(+strip BOM) ≡ Git
   - `checksum_unexplained` = bloqueante; sin allowlists ni prefijos  

6. **Fallidas:** filas con `finished_at IS NULL AND rolled_back_at IS NULL` → deben ser **0**.  
7. **Esquema:** `public_table_count` (referencia 6.2: **66** tablas; drift se reporta, no se corrige aquí).  
8. **Pendientes esperadas (exactamente estas dos, aún no aplicadas):**
   - `20261207200000_device_token_session_family`
   - `20261208120000_storage_object_lifecycle_r2`

**Esta fase no ejecuta** `prisma migrate deploy` ni backfill.

Señales emitidas:

| Señal | GO parcial |
|-------|------------|
| `signal_identity_ok` | IT pinneada |
| `signal_tls_ok` | TLS |
| `signal_read_only_ok` | RO |
| `signal_applied_baseline_ok` | `applied_ok_unique=58` |
| `signal_no_failed` | 0 fallidas |
| `signal_pending_two_ok` | las 2 nuevas pendientes |
| `signal_checksum_ok` | `checksum_unexplained=0` |
| `VERDICT` | `GO_FOR_MIGRATE_PLANNING` \| `NO_GO` |

---

## 4. Instrucciones exactas para el usuario

### 4.1 Self-test offline (ya autorizado; sin DB)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
node tools/fase6-3-7e2-1-postgresql-it-preflight.mjs --self-test
```

Esperado: `SELF_TEST=PASS`.

### 4.2 Obtener URL External (Render)

1. Abrir Render → PostgreSQL → **`drinkquest-integration-test`**.  
2. Confirmar Status Available / Ohio / Free / expiración 2026-12-30.  
3. Connections → copiar **External Database URL** al portapapeles.  
4. Verificar mentalmente: DB `drinkquest_integration_test`, user `drinkquest_test`, host pinneado Ohio.  
5. **No** pegar la URL en chat, issues, capturas ni `.env`.

### 4.3 Cargar URL vía portapapeles (sin imprimir secretos)

**Opción A — script helper (recomendado):**

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-1-load-it-url.ps1
```

- Lee el portapapeles.  
- Añade `sslmode=require` si falta.  
- Rechaza patrones `drinkquest-db` / DB `drinkquest`.  
- Asigna solo `$env:DRINKQUEST_TEST_DATABASE_URL` en **esta sesión**.  
- Ejecuta `node <ruta-absoluta>/fase6-3-7e2-1-postgresql-it-preflight.mjs --identity-preview` (import ESM desde `tools/`).  
- Imprime host/database/user/sslmode (nunca password).  
- Limpia el portapapeles.  
- **No** escribe archivos temporales ni `.env`.

**Opción B — manual (misma sesión PowerShell):**

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
$u = (Get-Clipboard -Raw).Trim()
if ($u -notmatch '[?&]sslmode=') {
  if ($u.Contains('?')) { $u = $u + '&sslmode=require' } else { $u = $u + '?sslmode=require' }
}
$env:DRINKQUEST_TEST_DATABASE_URL = $u
Remove-Variable u
Set-Clipboard -Value ''
# No ejecute Write-Host / echo de la variable.
```

### 4.4 Ejecutar preflight READ ONLY

```powershell
node tools/fase6-3-7e2-1-postgresql-it-preflight.mjs
```

O en un solo paso tras copiar la URL:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-1-load-it-url.ps1 -RunPreflight
```

### 4.5 Limpieza de sesión

```powershell
Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
```

Cerrar la ventana de PowerShell si ya no se necesita.

### 4.6 Qué pegar de vuelta en el chat (permitido)

Solo líneas del preflight **sin** URL, por ejemplo:

- `current_database=…` / `current_user=…` / `server_version=…`
- `applied_ok_unique=…` / `failed_unresolved=…` / `checksum_mismatches=…`
- `pending_ok=…` / `VERDICT=…`

---

## 5. Criterios GO / NO-GO para migraciones posteriores (E.2.2+)

### GO para planificar/autorizar `migrate deploy` en IT (fase futura)

Todos deben cumplirse:

1. Preflight `VERDICT=GO_FOR_MIGRATE_PLANNING`.  
2. Identidad: DB/user/host pinneados + TLS + READ ONLY.  
3. `applied_ok_unique=58`.  
4. `failed_unresolved=0`.  
5. `checksum_unexplained=0` (EOL/BOM explicados **no** bloquean; SQL alterado sí).  
6. Exactamente las **dos** migraciones nuevas pendientes (ninguna ya aplicada por accidente).  
7. Confirmación explícita del usuario para la **siguiente** fase (E.2.2 o equivalente).  
8. Orden futuro: primero FCM (`…device_token_session_family`), luego lifecycle R2 (`…storage_object_lifecycle_r2`); backfill lifecycle **después**, con `--dry-run` primero.

### NO-GO (no migrar)

Cualquiera de:

- Identidad / TLS / RO fallan.  
- Baseline ≠ 58 o hay migraciones fallidas sin resolver.  
- `checksum_unexplained>0` (discrepancia no explicada por EOL/BOM).  
- Una o ambas migraciones nuevas ya aplicadas o ausentes en el repo.  
- Drift grave de esquema sin análisis.  
- Intento de usar URL productiva.  
- Autorización de migrate no emitida aún (E.2.1 **no** autoriza deploy).  
- Re-preflight IT aún no ejecutado tras E.2.1b (no afirmar GO solo con offline).

---

## 6. Restricciones respetadas en E.2.1

| Restricción | Cumplimiento |
|-------------|--------------|
| No modificar producción / main / Android / web | Sí |
| No ejecutar migraciones ni backfill | Sí |
| No iniciar backend local ni Docker | Sí |
| No imprimir secretos / no persistir URL | Sí (diseño scripts) |
| No conectar otros servicios | Sí |
| No commit / merge / push / deploy | Sí |
| Detenerse antes de conectar sin credencial | **Sí — pendiente usuario** |

---

## 7. E.2.1b — Investigación checksums (24 mismatches)

### Resultado preflight real E.2.1 (usuario)

Identidad/TLS/RO OK · PG 18.7 · 66 tablas · 58 aplicadas · 0 fallidas · 2 pending · **`checksum_mismatches=24`** (todas `source=git-blob`) · `working_tree_crlf_files=21` · **VERDICT=NO_GO**.

### Comparación con herramientas anteriores

| Fase | Entorno | Método | Resultado |
|------|---------|--------|-----------|
| 6.3.2A | **Prod** Linux | Hash **working tree** CRLF | 21 falsos positivos |
| 6.3.2B / 6.3.4 | **Prod** | Hash **git-blob LF** | `checksum_mismatches=0` (correcto en prod) |
| E.2.1 inicial | **IT** (migrate 6.2 desde **Windows**) | Solo **git-blob LF** | 24 “mismatches” — **defecto de comparación para IT** |

Prisma guarda SHA-256 del archivo **tal como lo lee en `migrate deploy`**. En IT (Windows) suele ser **CRLF**; el blob Git / `.gitattributes eol=lf` es **LF** → distinto hash sin cambiar SQL.

### Evidencia offline (esta sesión)

| Prueba | Resultado |
|--------|-----------|
| HEAD vs `01f49e0` (58 históricas, LF-normalizado) | **`baseline_content_diff=0`** · 2 solo en HEAD (pendientes nuevas) |
| WT CRLF actuales | **21** archivos |
| Fixtures sintéticos LF/CRLF/BOM/SQL alterado | **PASS** (CRLF≠git; alterado→UNEXPLAINED; random no auto-aceptado) |
| `core.autocrlf` | true |
| `.gitattributes` | `prisma/migrations/**/migration.sql text eol=lf` |

**Causa probable:** las ~21–24 diferencias son **representación EOL** (IT Windows) vs blob LF — **no** modificación de SQL durante hardening. Las ~3 extra sobre 21 CRLF WT actuales encajan con migraciones aplicadas en 6.2 con CRLF que hoy están LF en el working tree (p. ej. familia `20261130*`).

**No verificado aún contra PostgreSQL IT** tras el fix → **no** se declara resuelto.

### Corrección tooling E.2.1b

- Clasificación: `MATCH_GIT_BLOB` / `MATCH_WT` / `MATCH_LF` / `MATCH_CRLF_FROM_GIT` / `MATCH_CRLF_FROM_LF` / BOM / `UNEXPLAINED_CONTENT_DIFF`.  
- `signal_checksum_ok` ⇔ `checksum_unexplained=0`.  
- Diagnóstico por migración: hashes cortos pg|git|wt|lf|crlfFromGit (sin secretos).  
- Flags: `--checksum-offline-fixtures`, `--baseline-diff-offline`.  
- Loader: limpieza portapapeles más tolerante; aviso `DATABASE_URL` sin imprimir valor.  
- Guards IT/TLS/RO intactos. **Sin** tocar SQL histórico ni `_prisma_migrations`.

---

## 8. E.2.1a — Corrección ERR_MODULE_NOT_FOUND

### Diagnóstico

| Ítem | Detalle |
|------|---------|
| Síntoma | `ERR_MODULE_NOT_FOUND` al ejecutar `-RunPreflight` |
| Ruta fallida | `C:\Users\Beto\AppData\Local\Temp\tools\db-url-identity.mjs` |
| Causa exacta | `fase6-3-7e2-1-load-it-url.ps1` generaba `dq-e21-probe-*.mjs` en `%TEMP%` con `import … from './tools/db-url-identity.mjs'`. En ESM, los imports relativos se resuelven desde **el archivo que importa**, no desde el cwd del repo → Node buscaba `%TEMP%\tools\…`. |
| No era | fallo de Node 24 per se, ni ausencia de `db-url-identity.mjs` en el repo |

### Corrección

1. Eliminado el probe temporal.  
2. Preview de identidad: `node tools/fase6-3-7e2-1-postgresql-it-preflight.mjs --identity-preview` (mismo módulo que importa `./db-url-identity.mjs` desde `backend/tools`).  
3. Rutas ancladas a `$PSScriptRoot` (independientes del cwd).  
4. Captura de stdout/stderr de Node en PS 5.1 para no mezclar exit code con logs; `ErrorActionPreference=Continue` alrededor de Node para no abortar por `console.error`.  
5. Limpieza de `DRINKQUEST_TEST_DATABASE_URL` en `catch` / fallos de preview.  
6. Guards intactos: pin IT, TLS obligatorio, rechazo prod.

### Validaciones offline (sin red / sin credenciales reales)

| Prueba | Resultado |
|--------|-----------|
| `--self-test` | PASS |
| `--offline-synthetic-flow` | PASS (IT sintética OK; prod host/DB/TLS rechazados) |
| `load-it-url.ps1 -OfflineValidation` desde `backend/` | **OFFLINE_VALIDATION=PASS** |
| Idem desde `%TEMP%` como cwd | **OFFLINE_VALIDATION=PASS** |

### Archivos tocados (solo tooling E.2.1)

- `tools/fase6-3-7e2-1-load-it-url.ps1`
- `tools/fase6-3-7e2-1-postgresql-it-preflight.mjs`
- `docs/FASE6_3_7E2_1_POSTGRESQL_IT_PREFLIGHT.md`

---

## 9. Estado de ejecución

| Paso | Estado |
|------|--------|
| Inventario / E.2.1a import fix | Hecho |
| Preflight IT real (E.2.1) | Ejecutado por usuario → NO_GO por checksum git-only |
| Diagnóstico offline E.2.1b | **PASS** (fixtures + baseline 01f49e0) |
| Re-preflight IT tras fix | **PENDIENTE usuario** |
| `migrate deploy` | **No autorizado** |

---

## 10. E.2.1d — Cierre tooling (offline)

| Cambio | Detalle |
|--------|---------|
| `MATCH_TRAILING_CRLF` | Desde blob Git: únicamente newline final `\n`→`\r\n` |
| `MATCH_WT` | Solo si contenido normalizado ≡ Git |
| PrismaClient | Import diferido + borrado de `DATABASE_URL` post-dotenv |
| Fixtures | LF / CRLF full / trailing / BOM / SQL alterado / prefijo / WT drift / 3 migs reales / prod URL |

Offline: **CHECKSUM_OFFLINE_FIXTURES=PASS** · **DOTENV_ISOLATION=PASS** · **OFFLINE_VALIDATION=PASS**.

Esperado en 3ª prevalidación IT (aún no ejecutada aquí):  
`34 MATCH_GIT_BLOB` · `21 MATCH_WT` · `3 MATCH_TRAILING_CRLF` · `checksum_unexplained=0`.

---

## 11. Comando exacto — tercera prevalidación real

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-1-load-it-url.ps1 -OfflineValidation
# Copiar External URL IT al portapapeles, luego:
Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e2-1-load-it-url.ps1 -RunPreflight
Remove-Item Env:DRINKQUEST_TEST_DATABASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
```

Pegar: `checksum_kind_count*`, `checksum_unexplained`, `signal_*`, `VERDICT`.

---

## 12. Próximo paso

1. Usuario: tercera prevalidación §11.  
2. Si `checksum_unexplained=0` y señales OK → `GO_FOR_MIGRATE_PLANNING` (sin migrate aún).  
3. Si unexplained > 0 → NO_GO.  
4. Prompt **E.2.2** solo con GO + autorización explícita.
