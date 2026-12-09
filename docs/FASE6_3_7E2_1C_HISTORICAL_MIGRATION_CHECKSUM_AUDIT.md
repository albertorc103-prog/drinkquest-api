# Fase 6.3.7E.2.1c — Auditoría histórica de 3 checksums UNEXPLAINED

**Estado:** INVESTIGACIÓN CERRADA. Hipótesis trailing-CRLF **implementada en tooling E.2.1d** (offline PASS). **Migrate no autorizado** hasta 3ª prevalidación IT.  
**Fecha:** 2026-12-08  
**Workspace:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD:** `ce78b797970aedd85980c1366f9e29a11d094631`

---

## 1. Contexto del segundo preflight IT

| Métrica | Valor |
|---------|--------|
| Identidad / TLS / READ ONLY | PASS |
| PostgreSQL | 18.7 · 66 tablas · 58 aplicadas · 0 fallidas |
| `MATCH_GIT_BLOB` | 34 |
| `MATCH_WT` | 21 |
| `UNEXPLAINED_CONTENT_DIFF` | **3** |
| Pendientes nuevas | 2 |
| `VERDICT` | **NO_GO** |

### Migraciones bajo investigación

| Migración | Prefijo PG (IT) | Prefijo Git HEAD |
|-----------|-----------------|------------------|
| `20261130120000_user_account_hard_delete` | `e77625e91f39` | `7ae56ae215cf` |
| `20261130140000_bar_account_hard_delete` | `69383e6d1c67` | `4a2fcd6d01f1` |
| `20261130160000_commercial_leads` | `432ba2ee8513` | `05c07afe8de4` |

---

## 2. Inventario de versiones históricas (Git)

| Migración | Commits que tocan el SQL | Notas |
|-----------|--------------------------|--------|
| `…user_account_hard_delete` | `c46033c` (alta B2, **con BOM**) → `18df67f` (strip BOM) | Ramas: B2 / `release/web-integration` |
| `…bar_account_hard_delete` | `c46033c` → `18df67f` | Idem |
| `…commercial_leads` | `f110e6a` (alta, **con BOM**) → `18df67f` | `feature/commercial-leads` |

Blobs distintos por path: **2** (BOM y post-BOM). No hay más reescrituras de contenido SQL en el historial.

### Evidencia Fase 6.2 / 6.2.1

- Primer `migrate deploy` IT falló en `…user_account_hard_delete` por **UTF-8 BOM** (`P3018` / `U+FEFF`) — DDL **no** ejecutado (`docs/FASE6_2_1_BOM_RECOVERY.md`).
- `migrate resolve --rolled-back` + re-deploy tras strip BOM (`18df67f`).
- Cierre 6.2: 58 aplicadas, IT OK (`docs/FASE6_2_POSTGRES_INTEGRATION.md`).
- Cuarta migración del lote (`…bar_deletion_assistance`) **nunca** tuvo BOM; no aparece en UNEXPLAINED.

### Respaldos / ramas revisadas

- Ramas: `backup/b2-pending-20261130`, `integration/account-deletion`, `feature/commercial-leads`, `release/web-integration`.
- Backups `backups/fase6-3-7*` : sin copias alternativas de estos `migration.sql`.
- Acta 6.3.2B / transcript (2026-12-01): WT de estas tres tenía **`hasCR true`** con `shaRaw` = prefijos PG actuales y `shaLF` = prefijos Git actuales.

---

## 3. Matriz de hashes (offline)

### 3.1 Variantes Git estándar (no coinciden con PG)

| Variante | user `e776…` | bar `6938…` | leads `432b…` |
|----------|:---:|:---:|:---:|
| HEAD / WT actual (LF) | prefijo Git | prefijo Git | prefijo Git |
| CRLF uniforme (todos los `\n`→`\r\n`) | no | no | no |
| BOM+LF (`c46033c`/`f110e6a`) | no | no | no |
| BOM+CRLF uniforme | no | no | no |
| Strip BOM / sin newline final | no | no | no |

### 3.2 Versión candidata reconstruida (coincide prefijo **y** SHA-256 completo)

**Regla:** contenido = blob Git HEAD (LF) con **un único** cambio: el newline **final** del archivo es `\r\n` en lugar de `\n`. Resto de líneas: LF. Conteo `\r` = **1**.

| Migración | SHA-256 completo (candidato = PG) | Bytes | CR | LF-normalizado ≡ Git |
|-----------|-----------------------------------|------:|----|----------------------|
| `…user_account_hard_delete` | `e77625e91f397ed8f5018fb170f47ee305db67e534bfd679bf7893e8f2899c2f` | 2390 | 1 | **Sí** |
| `…bar_account_hard_delete` | `69383e6d1c67549478e43343922308820909adaa7177bef575ff5cfdddf1d8d4` | 2161 | 1 | **Sí** |
| `…commercial_leads` | `432ba2ee8513af99a4263b09a926ed313178529825dbffda4ec78f4288132975` | 2083 | 1 | **Sí** |

Procedencia del patrón: working tree Windows observado el **2026-12-01** en auditoría 6.3.2B (transcript: `shaRaw` = estos prefijos, `shaLF` = Git). Coincide con lo que Prisma habría hasheado en `migrate deploy` IT tras el recover 6.2.x.

**No** se trata de coincidencia parcial de 12 hex: se calculó el digest completo y el prefijo de 12 coincide con el reportado desde PostgreSQL IT.

---

## 4. Diferencias SQL exactas

Comparación **LF-normalizada** (candidato PG vs HEAD):

| Aspecto | Resultado |
|---------|-----------|
| DDL / DML | **Idéntico** (diff 0) |
| Comentarios | Idénticos |
| BOM | Ausente en ambas formas aplicadas post-`18df67f` |
| EOL | Solo el **último** newline del archivo: `\r\n` (IT checksum) vs `\n` (Git) |

Clasificación: **diferencia de representación (trailing CRLF)** — **no** cambio de esquema.

vs versión BOM pre-`18df67f`: el cuerpo tras quitar `EF BB BF` = SQL actual; aquella versión **falló** antes de DDL; el checksum aplicado en IT corresponde al re-deploy **sin BOM** con trailing CRLF.

---

## 5. Causa identificada

1. Tras strip BOM, el SQL canónico (Git LF) es el ejecutado en IT.  
2. En el working tree Windows usado para `migrate deploy`, esos tres archivos quedaron con **LF + un `\r\n` final** (artefacto típico de editor/autocrlf parcial).  
3. Prisma almacena SHA-256 del archivo **tal cual en disco** → checksum IT = forma trailing-CRLF.  
4. El preflight E.2.1b prueba CRLF **uniforme** (`MATCH_CRLF_FROM_GIT`) y WT actual (ya renormalizado a LF puro) → no cubre “un solo CR al final” → `UNEXPLAINED_CONTENT_DIFF`.

**Incertidumbre residual:** baja. No se recuperó el archivo binario exacto de 2026-12-01 en un backup; la reconstrucción es determinista y el SHA-256 completo calza con los prefijos PG. Confirmación definitiva del digest completo en `_prisma_migrations` queda para un SELECT RO autorizado (fase posterior).

---

## 6. Impacto potencial en PostgreSQL IT

| Riesgo | Evaluación |
|--------|------------|
| Esquema distinto al SQL Git actual | **No** (contenido LF idéntico) |
| Objetos de hard-delete / commercial_leads incompletos | **No** atribuible al checksum; el fallo BOM original no aplicó DDL; el apply exitoso usó SQL equivalente |
| Futuro `migrate deploy` de las 2 nuevas | Independiente; estas 3 ya están applied |
| `migrate resolve` / rewrite SQL | **Prohibido** e innecesario si se acepta equivalencia EOL |

---

## 7. Propuesta de validación estructural READ ONLY (sin migrate)

Cuando se autorice una conexión RO puntual (no en esta fase):

1. Misma identidad pinneada + TLS + `SET TRANSACTION READ ONLY`.  
2. Verificar existencia de objetos creados por las 3 migraciones (tablas/columnas outbox, `commercial_leads`, etc. según SQL Git).  
3. `SELECT migration_name, checksum, finished_at, rolled_back_at FROM _prisma_migrations WHERE migration_name IN (…)`.  
4. Comparar `checksum` completo con la matriz §3.2 (sin imprimir secretos de conexión).  
5. No `resolve` / no rewrite.

**E.2.1d (hecho offline):** `MATCH_TRAILING_CRLF` en `tools/fase6-3-7e2-1-postgresql-it-preflight.mjs` — variante solo desde blob Git; SHA-256 completo; sin allowlist. Pendiente confirmación en 3ª prevalidación IT real.

---

## 8. Propuesta si se rechaza la equivalencia EOL

Reconstrucción **controlada** de PostgreSQL IT limpia (solo propuesta; **no** ejecutar aquí):

1. Snapshot/export metadatos si hace falta.  
2. Nueva instancia Free IT (o reset autorizado) con nombre `integration_test`.  
3. `migrate deploy` desde checkout LF limpio (CI/Linux o `git add --renormalize` en sesión controlada).  
4. Re-seed / fixtures 6.2.  
5. Teardown de la instancia antigua tras GO.  

Costo: tiempo ops + posibles horas Free Render; evita drift de checksums Windows.

---

## 9. Criterio GO / NO-GO

### GO_FOR_MIGRATE_PLANNING (tras re-preflight o RO estructural)

- Identidad/TLS/RO OK, 58 aplicadas, 0 fallidas, 2 pending.  
- Las 3 “UNEXPLAINED” quedan reclasificadas como **EOL trailing-CRLF** con SHA completo verificado (tooling actualizado **o** acta RO que confirme digests §3.2).  
- `checksum_unexplained` real (SQL distinto) = 0.  
- Autorización explícita E.2.2 para migrate de las **dos** nuevas únicamente.

### NO_GO (actual)

- Preflight aún reporta `UNEXPLAINED_CONTENT_DIFF=3` (tooling sin variante trailing-CRLF).  
- No se ha confirmado el digest **completo** de 64 hex desde PG en esta sesión (solo prefijos de 12 + reconstrucción offline).  
- **No migrate** hasta cerrar lo anterior.

---

## 10. DATABASE_URL tras `Remove-Item`

| Hallazgo | Detalle |
|----------|---------|
| `.env` local | Existe y **define** `DATABASE_URL` (valor no impreso). |
| User/Machine env | No definidos en esta máquina de trabajo. |
| Causa de “reaparición” | `import '@prisma/client'` en el preflight **carga `.env` al importar el módulo** y vuelve a setear `process.env.DATABASE_URL` **antes** del aviso. |
| Riesgo | Bajo para IT: el preflight **conecta solo** con `DRINKQUEST_TEST_DATABASE_URL` e ignora `DATABASE_URL` para PrismaClient. |
| Mitigación propuesta | Lazy-import de `PrismaClient` solo en el path que conecta; o leer `.env` sin exportar a `process.env`; documentar que el aviso puede ser inocuo si la URL IT está pinneada. |

---

## 11. Restricciones respetadas

Sin conexión PG · sin modificar SQL histórico · sin `_prisma_migrations` · sin migrate/resolve/reset · sin rebuild IT · sin backfill · sin relajar preflight en código · sin prod/Render/main/Android/web · sin secretos · sin commit/push/deploy.

---

## 12. Archivos

- `docs/FASE6_3_7E2_1C_HISTORICAL_MIGRATION_CHECKSUM_AUDIT.md` (este acta)
- Tooling E.2.1d: `tools/fase6-3-7e2-1-postgresql-it-preflight.mjs`, `tools/fase6-3-7e2-1-load-it-url.ps1`, `docs/FASE6_3_7E2_1_POSTGRESQL_IT_PREFLIGHT.md`

**Siguiente paso:** tercera prevalidación IT (`-RunPreflight`); si `3 MATCH_TRAILING_CRLF` y `checksum_unexplained=0` → GO_FOR_MIGRATE_PLANNING; luego E.2.2 solo con autorización.
