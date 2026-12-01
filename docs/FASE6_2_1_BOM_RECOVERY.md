# Fase 6.2.1 — BOM en migraciones + recuperación del runner

## 1. Causa raíz

Prisma `P3018` / PostgreSQL `42601` en `migrate-new-four`:

- El archivo `prisma/migrations/20261130120000_user_account_hard_delete/migration.sql` comenzaba con **UTF-8 BOM** (`EF BB BF` = U+FEFF).
- PostgreSQL interpreta el BOM como token inválido → `syntax error at or near U+FEFF`.
- La migración falló en el **primer carácter**; no alcanzó a ejecutar DDL.

## 2. Archivos afectados por BOM

| Archivo | BOM antes | Tras corrección |
|---------|-----------|-----------------|
| `20261130120000_user_account_hard_delete/migration.sql` | Sí (`EF BB BF`) | UTF-8 sin BOM |
| `20261130140000_bar_account_hard_delete/migration.sql` | Sí | UTF-8 sin BOM |
| `20261130160000_commercial_leads/migration.sql` | Sí | UTF-8 sin BOM |
| `20261130210000_bar_deletion_assistance/migration.sql` | No | Sin cambios |

Migraciones históricas (54): **solo lectura**; no modificadas.

## 3–4. Correcciones y verificación

- Reescritura con Node `fs.writeFileSync(..., 'utf8')` (no introduce BOM).
- `node tools/check-new-migration-bom.mjs` debe reportar OK en las 4.
- El runner completo y el de recuperación ejecutan este check **antes** de `migrate deploy` de las nuevas.

## 5. Cambios del runner

- `tools/check-new-migration-bom.mjs`
- `tools/fase6-2-inspect-failed-migration.mjs` (solo lectura: `_prisma_migrations` + tablas/columnas + fixtures)
- `tools/fase6-2-recover-resume.ps1` (reanuda desde `migrate-new-four`)
- Aislamiento reforzado: claves Redis/Stripe/mail/Storage/FCM **presentes** en el proceso (ganan sobre `.env`)
- Fixtures: ya no imprimen contraseña en claro

## 6. Procedimiento de recuperación (no reset)

Estado esperado de la IT:

- 54 migraciones históricas aplicadas
- Fixtures intactos
- Entrada fallida de `20261130120000_user_account_hard_delete` en `_prisma_migrations`
- Sin tablas `account_deletion_audits` / `storage_deletion_jobs` ni `sender_id` nullable aún

Pasos del script de recuperación:

1. Identidad + guard pinneados
2. BOM check
3. Inspect (sin cambios parciales → exit 0)
4. `npx prisma migrate resolve --rolled-back 20261130120000_user_account_hard_delete` **solo IT**
5. `migrate deploy` (4 nuevas)
6. schema post_new + assert fixtures
7. seed ×2
8. jest IT + unit
9. validate / generate / build

**No** usar `--applied`. **No** editar `_prisma_migrations` a mano. **No** `migrate reset` / `db push`.

## 7. Comando exacto (sesión del propietario)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
git checkout release/web-integration
git log -1 --oneline
# Esperado: commit 6.2.2 (fix recover-resume StrictMode) o posterior

powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-2-recover-resume.ps1
```

Requisito: `$env:DRINKQUEST_TEST_DATABASE_URL` ya definida en esa sesión.

### 7.1 Corrección 6.2.2 (StrictMode / `$Script:FailedMig`)

**Causa:** con `Set-StrictMode -Version Latest`, la expansión de `$Script:FailedMig` **dentro** del scriptblock pasado a `Invoke-Native` falla en Windows PowerShell 5.1 (“variable no establecida”), aunque estuviera asignada en el ámbito del script.

**Fix:** parámetro de script `-FailedMigrationName` (default `20261130120000_user_account_hard_delete`) y `-ArgumentList` explícito hacia el scriptblock de `prisma migrate resolve --rolled-back`.

## 8. Producción

Intacta: sin push, sin deploy, sin escritura a `drinkquest-db`, sin cambios en Android/web/DNS/`.env`.

## 9. Cierre

Fase 6.2 **sigue abierta** hasta pegar `docs/FASE6_2_IT_RUN_LOG.md` tras esta recuperación.
