# Fase 6.3.2C — Comprobaciones finales previas al despliegue

**Estado: CERRADA** (2026-12-01) tras RO propietario @ `e336412`.  
**Despliegue / merge / push:** no ejecutados en esta fase. Continuación: **6.3.2D** (Magazine).

## 1. Cierre Fase 6.3.2B

| Ítem | Valor |
|------|--------|
| HEAD al re-RO | `2c1ca5c` |
| `checksum_mismatches` | **0** |
| `failed_unresolved` | **0** |
| `prod_only_applied` | **0** |
| `pending_vs_candidate` | **5** |
| `rolled_back` | **1** (`20250625120000_saas_plans_and_banner`) |
| Causa 21 mismatches | CRLF working tree vs LF blob/prod — **confirmado falso positivo** |

Informe 6.3.2B: `docs/FASE6_3_2B_CHECKSUM_AUDIT.md` → **CERRADA**.

## 2. Migración histórica rolled back — `20250625120000_saas_plans_and_banner`

### Contexto en repo

- SQL local (único paso): `ALTER TABLE "bars" ADD COLUMN IF NOT EXISTS "banner_url" TEXT;`
- Historia: fallo P3009 en Render → `migrate resolve --rolled-back` + migración partida en `…20001` / `…20002` (`RENDER_BOOTSTRAP_REPAIR_SAAS` en bootstrap, solo si flag=1).
- Checksum canónico local (git blob): `a39a9d7eb32b56b3d12c8a6efcc93ce71f2dc99fb07226b8ec0eedef155c34ba`

### Consulta RO (también en `--predeploy-details`)

```sql
SELECT
  id::text AS id,
  migration_name,
  checksum,
  started_at,
  finished_at,
  rolled_back_at,
  applied_steps_count
FROM "_prisma_migrations"
WHERE migration_name = '20250625120000_saas_plans_and_banner'
ORDER BY started_at ASC NULLS LAST;
```

Interpretación esperada (a confirmar con salida del propietario):

| Pregunta | Cómo leerla |
|----------|-------------|
| Cantidad de registros | `count(*)` de esa query |
| Rolled back histórico | fila con `rolled_back_at IS NOT NULL` |
| Apply exitoso posterior | fila con `finished_at IS NOT NULL AND rolled_back_at IS NULL` |
| Checksum exitoso vs local | igual a `a39a9d7e…` |

**No** modificar `_prisma_migrations`. Si existe apply exitoso, el rolled_back histórico **no bloquea** el deploy.

### Cierre SaaS (evidencia propietario)

| Campo | Resultado |
|-------|-----------|
| `saas_row_count` | 2 |
| `saas_rolled_back_rows` | 1 |
| `saas_applied_ok_rows` | 1 |
| Checksum apply exitoso | coincidente con local |
| `saas_status` | **HAS_SUCCESSFUL_APPLY** → **RESUELTO** |

## 3. Migración octubre — `20261020154500_unpublish_magazine_demo_seeds`

### SQL exacto

```sql
UPDATE "magazine_editorials"
SET
  "published" = false,
  "updated_at" = CURRENT_TIMESTAMP
WHERE "bar_id" IS NULL
  AND "deleted_at" IS NULL
  AND "published" = true;
```

| Aspecto | Análisis |
|---------|----------|
| Tabla | `magazine_editorials` |
| Condición | `bar_id IS NULL` ∧ `deleted_at IS NULL` ∧ `published = true` |
| Campos | `published → false`, `updated_at → now()` |
| DELETE | **No** |
| Impacto editorial real | Solo editoriales **sin bar** aún publicadas (demos seed). Editoriales con `bar_id` **no** se tocan |
| Idempotencia | Segunda ejecución afecta 0 filas (ya `published=false`) |
| PII | No selecciona títulos/cuerpos en el diagnóstico |

### SELECT de impacto (solo conteo)

```sql
SELECT count(*)::int AS affected_published_barless
FROM "magazine_editorials"
WHERE "bar_id" IS NULL
  AND "deleted_at" IS NULL
  AND "published" = true;
```

**No** ejecutar el UPDATE desde herramientas de diagnóstico.

## 4. Herramienta final

`tools/fase6-3-production-migrations-readonly.mjs`

- Conserva: identidad, TLS, READ ONLY, timeouts, sin `DATABASE_URL`, checksum Git/LF.
- **Nuevo:** `--predeploy-details` → detalle SaaS + conteo octubre en la misma TX.
- **Fix:** agrupa múltiples filas por `migration_name` (rolled_back + applied).
- Self-test ampliado (agrupación + SQL octubre).

## 5. Candidato y seguridad de arranque

| Check | Resultado |
|-------|-----------|
| `main` | `f0ef74e` |
| Código IT | `38e969b`; tip docs/tools posteriores **sin** cambios en `src/` / migraciones pendientes |
| SHA-256 4 migs nov-30 | sin cambio (`E776…`, `6938…`, `432B…`, `C30E…`) |
| SHA-256 octubre | `462749A0C47249BE49AE071D1719C02C37ABC13C9DF4DA0C0173F62AAEF16BD3` |
| `SKIP_DB_SEED=1` | reconocido en `scripts/render-bootstrap.mjs` (omite seed) |
| Stripe cancel | off salvo env `true` (no implementar / no activar) |
| `BAR_HARD_DELETE_ALLOW_STRIPE_LINKED` | solo si `=1`; **ausente** en primer deploy |
| Working tree | limpio salvo `backups/` untracked (no commit) |

## 6. Comando exacto del propietario (PowerShell 5.1)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
git checkout release/web-integration
git rev-parse --short HEAD

node .\tools\fase6-3-production-migrations-readonly.mjs --self-test

$env:DRINKQUEST_PROD_READONLY_DATABASE_URL = 'postgresql://USER:PASS@HOST:5432/drinkquest?sslmode=require'
$env:DRINKQUEST_PROD_EXPECTED_HOST = 'HOST'
$env:DRINKQUEST_PROD_EXPECTED_DATABASE = 'drinkquest'
$env:DRINKQUEST_PROD_EXPECTED_USER = 'USER'

node .\tools\fase6-3-production-migrations-readonly.mjs --predeploy-details

Remove-Item Env:DRINKQUEST_PROD_READONLY_DATABASE_URL
Remove-Item Env:DRINKQUEST_PROD_EXPECTED_HOST
Remove-Item Env:DRINKQUEST_PROD_EXPECTED_DATABASE
Remove-Item Env:DRINKQUEST_PROD_EXPECTED_USER
```

Pegar salida (sin secretos). Revisar: `saas_applied_ok_rows`, `october_affected_published_barless`.

## 7. Procedimiento posterior (NO ejecutar ahora) — integración + deploy

1. Confirmar Auto-Deploy **off** en `drinkquest-api`.  
2. Confirmar SHA prod actual ≈ `f0ef74e`.  
3. Backup ya verificado (§3.0 plan 6.3.1) — opcional refrescar si pasó mucho tiempo.  
4. Salida `--predeploy-details` OK (saas con apply exitoso; octubre conteo anotado).  
5. En Render env (antes del Manual Deploy): `SKIP_DB_SEED=1`; CORS con web; Stripe/BAR override **ausentes**.  
6. **Con autorización:** merge `release/web-integration` → `main` (ff o PR).  
7. **Con autorización:** `git push origin main`.  
8. Manual Deploy del commit en `main`.  
9. Logs: migrate deploy de las 5 pendientes; seed omitido; health ambas URLs.  
10. Smoke no destructivo; Android ≥ 12; web `NEXT_PUBLIC_API_BASE_URL` **después**.

### Comandos de integración (plantilla — no correr)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
git checkout main
git merge --ff-only release/web-integration
git push origin main
# Luego Manual Deploy en Render Dashboard
```

## 8. Bloqueadores pendientes

| Ítem | ¿Bloquea 6.3.2 deploy? |
|------|-------------------------|
| Re-RO `--predeploy-details` (saas + octubre) | **Sí** — pendiente salida propietario |
| Autorización explícita merge/push/deploy | **Sí** |
| Backup estructural | Hecho (6.3.1 §3.0) |
| Checksums 21 | **Resuelto** |
| Stripe real / APK assistance | No bloqueante API |
| `NEXT_PUBLIC_API_BASE_URL` | Fuera de este paso |

## 9. Restricciones cumplidas

Sin prod writes, sin SQL edit, sin migrate/seed/push/merge/deploy, sin Android/web/Render env desde el agente.
