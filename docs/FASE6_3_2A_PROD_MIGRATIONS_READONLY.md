# Fase 6.3.2A — Diagnóstico RO de migraciones de producción

**Estado:** herramienta lista; **ejecución contra prod solo por el propietario** en sesión externa.  
**Agente Cursor:** no ejecuta esta herramienta contra producción.

## Git verificado (preparación)

| Ítem | Valor |
|------|--------|
| Workspace | `C:\Users\Beto\Documents\vesper\backend` |
| Rama | `release/web-integration` |
| Candidato tip (al preparar tool) | `d820606` + commits docs/tool 6.3.2A |
| Código IT validado | `38e969b` |
| `main` | `f0ef74e` |
| Cambios funcionales tras `38e969b` | **Ninguno** (solo documentación / herramientas) |

## Respaldo (contexto)

Ver `docs/FASE6_3_1_PRODUCTION_RELEASE_PLAN.md` §3.0 — verificado estructuralmente 2026-12-01 19:48 UTC.  
No se accedió al contenido del backup desde el agente.

## Identidad que debe confirmar el propietario

En **Render Dashboard → `drinkquest-db` → Info / Connections** anotar:

| Campo | Origen en UI | Variable a definir |
|-------|--------------|--------------------|
| Host External | hostname de External Database URL | `DRINKQUEST_PROD_EXPECTED_HOST` |
| Database | path/nombre DB | `DRINKQUEST_PROD_EXPECTED_DATABASE` |
| User | preferir rol **de solo lectura** si ya existe; si no, el user External actual (la herramienta fuerza `SET TRANSACTION READ ONLY`) | `DRINKQUEST_PROD_EXPECTED_USER` |

La herramienta **rechaza**:

- Ausencia de `DRINKQUEST_PROD_READONLY_DATABASE_URL`
- Uso implícito de `DATABASE_URL` / `.env`
- Host/DB de IT (`drinkquest_integration_test` / host IT pinneado)
- `sslmode` ausente/`disable`/`allow`
- Discrepancias host/db/user vs expected
- Migraciones fallidas sin resolver, checksum mismatch, o migraciones aplicadas en prod ausentes del candidato

## Credenciales temporales (sesión PowerShell)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend

# 1) Self-test local (sin producción)
node .\tools\fase6-3-production-migrations-readonly.mjs --self-test

# 2) Pegar External URL de LECTURA (sslmode=require). NO commitear.
$env:DRINKQUEST_PROD_READONLY_DATABASE_URL = 'postgresql://USER:PASS@HOST:5432/DBNAME?sslmode=require'

# 3) Identidad confirmada en Dashboard (debe coincidir con la URL)
$env:DRINKQUEST_PROD_EXPECTED_HOST = 'HOST-TAL-CUAL-EN-RENDER'
$env:DRINKQUEST_PROD_EXPECTED_DATABASE = 'NOMBRE-DB'
$env:DRINKQUEST_PROD_EXPECTED_USER = 'USER-LECTURA-O-EXTERNAL'

# 4) Diagnóstico (+ detalle saas/octubre en una sola TX READ ONLY)
node .\tools\fase6-3-production-migrations-readonly.mjs --predeploy-details

# 5) Limpiar secretos de la sesión
Remove-Item Env:DRINKQUEST_PROD_READONLY_DATABASE_URL
Remove-Item Env:DRINKQUEST_PROD_EXPECTED_HOST
Remove-Item Env:DRINKQUEST_PROD_EXPECTED_DATABASE
Remove-Item Env:DRINKQUEST_PROD_EXPECTED_USER
```

Pegar en el chat **solo** la salida del script (ya no incluye contraseñas). Si exit code = 2, hay discrepancias bloqueantes.  
Ver también `docs/FASE6_3_2C_PREDEPLOY_FINAL_CHECKS.md`.

## Códigos de salida

| Code | Significado |
|------|-------------|
| 0 | Diagnóstico OK (puede haber PENDING pre-deploy) |
| 1 | Error de config/conexión/identidad |
| 2 | Discrepancia de migraciones (failed / checksum / prod-only) |
