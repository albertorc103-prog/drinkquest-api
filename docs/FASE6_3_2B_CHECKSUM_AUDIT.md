# Fase 6.3.2B — Auditoría de checksums históricos de Prisma

**Estado: CERRADA** (2026-12-01).  
Re-diagnóstico RO del propietario con checksum canónico: **`checksum_mismatches=0`**. Las 21 discrepancias iniciales fueron **falsos positivos CRLF/LF**.  
Despliegue: no autorizado en 6.3.2B; continuación en **6.3.2C**.

## 1. Hallazgos del diagnóstico RO (propietario)

| Métrica | Valor |
|---------|--------|
| HEAD | `9c86deb` |
| PG prod | 18.4 / DB `drinkquest` / 61 tablas public |
| `_prisma_migrations` | 54 filas (53 applied_ok, 0 failed, **1 rolled_back**) |
| Locales | 58 |
| Pendientes | **5** (magazine + 4 de nov-30) |
| Prod-only | 0 |
| Checksum mismatches reportados | **21** |

## 2. Causa raíz (verificada offline)

`.gitattributes` fuerza `prisma/migrations/**/migration.sql` → **`eol=lf`**.

En el working tree de Windows, **24** archivos `migration.sql` aparecen con **CRLF** (conversión local).  
De ellos, **21** no son las pendientes del deploy → **exactamente 21** “discrepancias”.

Prueba sobre `20260713120000_bar_coordinates`:

| Fuente | Bytes | CR | SHA-256 |
|--------|------:|----|---------|
| Working tree (Windows) | 237 | sí | `291ec6a2…` |
| Blob Git `HEAD:` (LF) | 234 | no | `5931092b…` |
| WT normalizado LF | 234 | no | `5931092b…` (= blob) |

El diagnóstico 6.3.2A hasheaba el **working tree crudo** → falsos positivos frente a checksums guardados en prod (aplicados desde checkout LF en Render/Linux).

**No** indica, por sí solo, que el SQL histórico en producción sea distinto al del candidato.  
**No** se reescribieron migraciones. **No** se ejecutó `migrate resolve`.

## 3. Lista completa de las 21 (CRLF WT ∩ no pendientes)

1. `20260713120000_bar_coordinates`  
2. `20260715180000_bar_special_drinks`  
3. `20260715190000_special_drink_materialize`  
4. `20260715200000_notification_news_types`  
5. `20260715220000_bar_mission_seasons`  
6. `20260715230000_promotion_event_theme`  
7. `20260715240000_rooftop_packages`  
8. `20260715241000_rooftop_notification_types`  
9. `20260715250000_bar_reservations`  
10. `20260715251000_reservation_enums`  
11. `20260715260000_global_events`  
12. `20260715261000_global_event_notifications`  
13. `20260719140000_bar_venue_events`  
14. `20260719160000_device_tokens_fcm`  
15. `20260719180000_feed_post_type_leaderboard`  
16. `20260719200000_magazine_editorials`  
17. `20260721010000_bar_opening_hours`  
18. `20260722010000_user_quest_achievement_progress` *(inferida; truncada en el prompt)*  
19. `20260820180000_feed_mention_friend_post_notifications` *(inferida)*  
20. `20260821160000_chat_voice_notes` *(inferida)*  
21. `20260826190000_chat_participant_hidden` *(inferida)*  

CRLF también en pendientes (no cuentan como mismatch vs prod):  
`20261130120000_*`, `20261130140000_*`, `20261130160000_*`.

## 4. Pendientes de deploy (sin cambio)

- `20261020154500_unpublish_magazine_demo_seeds`  
- `20261130120000_user_account_hard_delete`  
- `20261130140000_bar_account_hard_delete`  
- `20261130160000_commercial_leads`  
- `20261130210000_bar_deletion_assistance`  

## 5. Corrección del diagnóstico

`tools/fase6-3-production-migrations-readonly.mjs` ahora compara con checksum **canónico**:

1. Contenido del **blob Git** `HEAD:prisma/migrations/…/migration.sql` (preferido), o  
2. Working tree **normalizado a LF**.

Herramienta offline: `tools/fase6-3-2b-checksum-audit.mjs` (sin red).

## 6. Qué debe hacer el propietario

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
node .\tools\fase6-3-2b-checksum-audit.mjs
node .\tools\fase6-3-production-migrations-readonly.mjs --self-test

# Luego re-ejecutar RO prod (mismas vars expected + URL lectura) con el binario actualizado.
```

Esperado tras el fix: **`checksum_mismatches=0`** (salvo SQL realmente distinto).  
Pendientes seguirán en 5.  
Identificar en la salida cuál es la migración **rolled_back** (1) y reportarla.

Opcional (higiene local, no obligatorio para el re-diagnóstico):  
`git add --renormalize prisma/migrations` + commit aparte — **solo con autorización**; no forma parte del deploy.

## 7. Veredicto

| Pregunta | Respuesta |
|----------|-----------|
| ¿SQL histórico corrupto en prod? | **No evidenciado** por estos 21 mismatches |
| ¿Bloquea el merge/deploy por checksum falso? | Tras re-RO con canónico: **probable no** |
| ¿Despliegue autorizado ahora? | **No** — suspendido hasta salida RO actualizada |
| ¿Rolled back (1)? | Pendiente de nombre exacto en el re-run |

## 8. Restricciones respetadas

Sin migrate deploy/resolve/reset/push/merge/deploy Render; sin modificar SQL histórico; sin tocar el backup; sin producción desde Cursor.
