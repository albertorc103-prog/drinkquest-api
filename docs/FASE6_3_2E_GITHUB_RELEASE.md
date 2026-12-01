# Fase 6.3.2E — Integración en `main` y push a GitHub

**Estado: COMPLETADA** (integración + push).  
**Render Manual Deploy:** **NO ejecutado**.  
**Auto-Deploy:** Off (confirmado por propietario) → Live sigue en binario previo hasta deploy explícito.

## 1. Cierre 6.3.2D

Magazine preview = 6/6 demos → migración octubre **aprobada técnicamente**.  
`docs/FASE6_3_2D_MAGAZINE_UNPUBLISH_VALIDATION.md` → **CERRADA**.

## 2. Render (contexto; sin deploy)

| Campo | Valor |
|-------|--------|
| Servicio | `drinkquest-api` Live |
| SHA desplegado al momento del push | `f0ef74e` |
| Auto-Deploy | **Off** |
| Build / Start | `render:build` / `render:start` |

## 3. Pre-integración Git

| Check | Resultado |
|-------|-----------|
| `main` / `origin/main` previos | `f0ef74e` |
| Candidato FF | `131855e` |
| Tip `main` / `origin/main` | confirmar con `git rev-parse --short HEAD` / `git ls-remote origin refs/heads/main` (post-push docs) |
| merge-base | `f0ef74e` → FF OK |
| Working tree | limpio (`backups/` ignored) |
| 5 migraciones pendientes | SHA intactos |

## 4. Validación final del candidato

| Chequeo | Resultado |
|---------|-----------|
| `npx prisma validate` | PASS |
| `npx prisma generate` | PASS |
| `node tools/jest-unit-related.mjs` | **14 suites / 99 tests PASS** (0 integration) |
| `npm run render:build` | PASS |
| Artefactos | `dist/main.js` + `dist-seed/prisma/seed.js` OK |
| `SKIP_DB_SEED=1` | reconocido en `render-bootstrap.mjs` |
| Build escribe PG | **No** (`migrate:check` solo archivos) |
| IT tools en start | **No** participan |

## 5. Integración y push

| Paso | Resultado |
|------|-----------|
| SHA anterior producción / main | `f0ef74e` |
| Ref respaldo | tag local `backup/pre-fase6.3.2e-f0ef74e` → `f0ef74e` |
| `git merge --ff-only release/web-integration` | **OK** → `131855e` |
| Commits docs post-FF en `main` | `1bad2a7`+ (cierre informe) |
| `git push origin main` | **OK** (sin `--force`; rango desde `f0ef74e`) |
| `origin/main` | coincide con `main` local tras el push |

## 6. Archivos / alcance del release

Incluye desde `f0ef74e`: account deletion USER/BAR, commercial leads, CORS web, seed seguro, 5 migraciones pendientes, tools/docs Fase 6.x.  
Tests/IT runners no se ejecutan en Render start.

## 7. Riesgos pendientes (pre-Manual-Deploy)

1. Configurar en Render **antes** del deploy: `SKIP_DB_SEED=1`, `CORS_ORIGINS` (+ web), Stripe/BAR override **ausentes**.  
2. Primer start aplicará **5** migraciones (octubre demos + 4 nov-30).  
3. Seed omitido si `SKIP_DB_SEED=1`.  
4. No activar `NEXT_PUBLIC_API_BASE_URL` aún.  
5. Rollback de servicio ≠ rollback de SQL / hard-deletes.

## 8. Confirmación

Push a GitHub **no** despliega con Auto-Deploy Off. Producción Live permanece en **`f0ef74e`** hasta autorización de Manual Deploy (fase posterior).
