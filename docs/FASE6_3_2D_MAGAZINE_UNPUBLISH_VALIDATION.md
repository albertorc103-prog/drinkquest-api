# Fase 6.3.2D — Validación Magazine (unpublish demos)

**Estado: CERRADA** (2026-12-01).  
Preview propietario: `ALL_SIX_MATCH_HISTORICAL_DEMO_SEEDS` (`unknown_titles=0`).  
**Migración octubre `20261020154500_unpublish_magazine_demo_seeds`: APROBADA TÉCNICAMENTE** para el próximo migrate deploy (aún no ejecutado).

## 1. Cierre 6.3.2C (resumen)

| Ítem | Resultado propietario |
|------|------------------------|
| Self-test | 16/16 (en `e336412`; tip posterior puede sumar tests) |
| checksum / failed / prod-only | 0 |
| pending | 5 |
| SaaS | **HAS_SUCCESSFUL_APPLY** — hallazgo **cerrado** |
| `october_affected_published_barless` | **6** |

## 2. Origen de las demos (código)

Migración `20260719200000_magazine_editorials`:

- Comentario: *Seed editorial samples (sin bar/drink; admin puede enlazar después)*.
- **Exactamente 6** `INSERT` con `gen_random_uuid()`, **sin** `bar_id` / `drink_id`, `published=true`.

| # | Título (seed) | Sección |
|---|----------------|---------|
| 1 | Penicillin | STRONG |
| 2 | Zombie Tiki | STRONG |
| 3 | B-52 | STRONG |
| 4 | Espresso Martini | PARA_DATE |
| 5 | French 75 | PARA_DATE |
| 6 | Paloma Rosa | PARA_DATE |

IDs: aleatorios en apply → **no** fijados en repo.  
**Slug:** el modelo `MagazineEditorial` **no tiene** columna `slug` (solo `id`, `title`, …).

Migración octubre `20261020154500_unpublish_magazine_demo_seeds`:

- Comentario: *Despublicar editoriales de demo insertadas sin bar_id (Penicillin, Espresso Martini, etc.)*.
- Finalidad: quitar del feed público las demos sembradas sin establecimiento.

## 3. ¿Puede haber barless legítimos?

Sí. `MagazineService.create()` acepta `barId: input.barId || null` (editoriales admin de plataforma sin bar).  
Por eso el conteo `=6` **sugiere** pero no prueba solo: hace falta cruzar **títulos** con el set demo.

## 4. Comparación con el hallazgo de 6

| Evidencia | Valor |
|-----------|--------|
| Demos sembradas en SQL | **6** |
| Afectados en prod (conteo RO) | **6** |
| Coincidencia de cantidad | Exacta |
| Confirmación por título | Requiere `--magazine-preview` |

## 5. Herramienta

`tools/fase6-3-production-migrations-readonly.mjs`

- `--magazine-preview` → SELECT `id`, `title`, `published`, `created_at` (+ `slug=n/a`) para el mismo filtro de la migración; marca `demo_seed_title=true/false`.
- También se ejecuta al usar `--predeploy-details`.

## 6. Comando propietario

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend

$env:DRINKQUEST_PROD_READONLY_DATABASE_URL = 'postgresql://USER:PASS@HOST:5432/drinkquest?sslmode=require'
$env:DRINKQUEST_PROD_EXPECTED_HOST = 'HOST'
$env:DRINKQUEST_PROD_EXPECTED_DATABASE = 'drinkquest'
$env:DRINKQUEST_PROD_EXPECTED_USER = 'USER'

node .\tools\fase6-3-production-migrations-readonly.mjs --magazine-preview

Remove-Item Env:DRINKQUEST_PROD_READONLY_DATABASE_URL
Remove-Item Env:DRINKQUEST_PROD_EXPECTED_HOST
Remove-Item Env:DRINKQUEST_PROD_EXPECTED_DATABASE
Remove-Item Env:DRINKQUEST_PROD_EXPECTED_USER
```

Buscar: `magazine_preview_status=ALL_SIX_MATCH_HISTORICAL_DEMO_SEEDS` y `magazine_preview_unknown_titles=0`.

## 7. Aprobación técnica (evidencia propietario)

| Campo | Valor |
|-------|--------|
| `magazine_preview_count` | 6 |
| `known_demo_titles` | 6 |
| `unknown_titles` | 0 |
| `status` | **ALL_SIX_MATCH_HISTORICAL_DEMO_SEEDS** |
| Títulos | B-52, Espresso Martini, French 75, Paloma Rosa, Penicillin, Zombie Tiki |
| `created_at` | 2026-07-19T23:54:38.552Z (las seis) |

**Veredicto:** autorizar la migración de octubre en el deploy futuro. No ejecutar migrate desde esta fase.

## 8. Restricciones

Sin UPDATE/DELETE/migrate/push/merge/deploy; sin Android/web; sin conexión prod desde Cursor.
