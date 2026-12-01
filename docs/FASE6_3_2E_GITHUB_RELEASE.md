# Fase 6.3.2E — Integración en `main` y push a GitHub

**Estado:** en curso / completar tras merge+push.  
**Render Manual Deploy:** **NO autorizado / NO ejecutado**.  
**Auto-Deploy:** Off (confirmado por propietario).

## 1. Cierre 6.3.2D

Magazine preview = 6/6 demos históricas → migración octubre **aprobada técnicamente**.  
Informe: `docs/FASE6_3_2D_MAGAZINE_UNPUBLISH_VALIDATION.md` → **CERRADA**.

## 2. Render (solo lectura operativa)

| Campo | Valor |
|-------|--------|
| Servicio | `drinkquest-api` |
| Repo | `albertorc103-prog/drinkquest-api` |
| Branch | `main` |
| SHA desplegado (Live) | `f0ef74e` |
| Auto-Deploy | **Off** |
| Build / Start | `npm ci && npm run render:build` / `npm run render:start` |

## 3. Pre-integración Git (verificado)

| Check | Resultado |
|-------|-----------|
| `main` local | `f0ef74e` |
| `origin/main` | `f0ef74e` |
| `release/web-integration` | `a37ddd1` (+ commit docs 6.3.2E) |
| merge-base | `f0ef74e` (main ancestro → FF posible) |
| Working tree | limpio (solo `backups/` untracked, no versionado) |
| Secretos en Git | no |
| 5 migraciones pendientes | SHA intactos |

## 4. Validación final del candidato

*(rellenar con salidas locales)*

| Chequeo | Resultado |
|---------|-----------|
| `npx prisma validate` | |
| `npx prisma generate` | |
| `node tools/jest-unit-related.mjs` | |
| `npm run render:build` | |
| Artefactos `dist/main.js`, `dist-seed/prisma/seed.js` | |
| `SKIP_DB_SEED` en bootstrap | reconocido |
| Build escribe PG | **No** (`render:build` no migrate/seed) |

## 5. Integración y push

| Paso | Resultado |
|------|-----------|
| Tag/ref respaldo `f0ef74e` | |
| `git merge --ff-only release/web-integration` | |
| SHA final `main` | |
| `git push origin main` | |
| `origin/main` == HEAD | |

## 6. Riesgos pendientes (post-push, pre-deploy)

- Manual Deploy aún no autorizado.
- Configurar `SKIP_DB_SEED=1` y CORS en Render **antes** del deploy futuro.
- migrate deploy aplicará 5 pendientes (octubre + 4 nov-30).
- Stripe cancel / APK assistance: no bloquean merge.
- Redeploy binario viejo no revierte SQL.

## 7. Confirmación

Push a GitHub **no** dispara deploy con Auto-Deploy Off. Producción Live permanece en `f0ef74e` hasta Manual Deploy explícito.
