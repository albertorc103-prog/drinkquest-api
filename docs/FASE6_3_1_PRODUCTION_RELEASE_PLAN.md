# Fase 6.3.1 — Preparación del despliegue en producción

**Estado:** preparación documental/técnica **completa**.  
**Despliegue / push / merge / Dashboard Render:** **NO autorizados / NO ejecutados**.  
**Cierre Fase 6.2:** aprobado formalmente (commit documental `668f8dc`).

Confirmación de alcance: este informe cubre los **10 apartados** del brief 6.3.1 (estado, auditoría, Render, backup, env, Android, riesgos, plan 6.3.2, restricciones, entregable).

---

## 0. SHA definitivo del candidato y estado Git

| Ítem | Valor |
|------|--------|
| Workspace backend | `C:\Users\Beto\Documents\vesper\backend` |
| Rama candidata | `release/web-integration` |
| **SHA tip candidata** | HEAD de `release/web-integration` al cierre 6.3.1 (código IT `38e969b` + docs `668f8dc`/`8c7ed8b`+) |
| SHA código IT validado | `38e969b` |
| SHA cierre documental 6.2 | `668f8dc` |
| SHA plan 6.3.1 (cuerpo) | `8c7ed8b` |
| `main` local | `f0ef74e` (**sin modificar**) |
| Origin | `https://github.com/albertorc103-prog/drinkquest-api.git` |
| Push | **no** |
| Merge a `main` | **no** |
| Untracked local | `backups/` — **excluido de Git** |

**SHA recomendado para la futura Fase 6.3.2:** el HEAD actual de `release/web-integration` tras los commits documentales 6.2/6.3.1 (ancestro de código validado: `38e969b`). Confirmar con `git rev-parse HEAD` antes del merge.

---

## 1. Auditoría `f0ef74e` → `release/web-integration`

### 1.1 Resumen cuantitativo

- ~**100 archivos** tocados; ~**+9661 / −1270** líneas (diff `f0ef74e...38e969b`).
- Commits relevantes: eliminación de cuenta USER/BAR + outbox, commercial leads, CORS web, guards IT, runners Fase 6.2, seed seguro, docs.

### 1.2 Cambios funcionales incorporados (producción)

| Área | Cambio |
|------|--------|
| USER hard-delete | `POST /users/me/delete` → hard delete + liberar email + outbox Storage + auditoría |
| BAR hard-delete | Cierre comercial; **409** si Stripe vinculado sin cancelación operativa |
| Assistance BAR | `POST /users/me/bar-deletion-assistance-request` (no elimina, no cancela Stripe) |
| Outbox Storage | `storage_deletion_jobs` + worker `StorageDeletionService` (poll ~15s) |
| Outbox suscripción | `subscription_cancellation_jobs` + worker (Stripe **bloqueado** por política) |
| Revocación acceso | `AccessRevocationService` (JWT denylist / disconnect) |
| Chat | `sender_id` nullable + SET NULL; lectura tolerante |
| Commercial leads | API pública + admin; honeypot; idempotencia; dedupe |
| CORS | Merge de `drinkquest.app` / `www` / API origins + `CORS_ORIGINS` |
| Seed | Admin: no pisa password salvo flag; catálogo no destructivo |
| Magazine / feed | Filtro Legend / ventana venue-event (commits previos en la rama) |
| Migración magazine | `20261020154500_unpublish_magazine_demo_seeds` (en el delta vs `main`) |

### 1.3 Cambios previos ajenos a “integración web” estricta

Incluidos en el mismo candidato porque la rama parte de consolidaciones 3.x/4.x:

- Hard-delete USER/BAR y workers (Fase 3.x).
- Commercial leads (Fase 4.1).
- Ajustes magazine/venue-events y sync de catálogo anidado (`backend/prisma/data/…`).
- Docs de validación 2.x / 3.2 / 4.1 / 6.x y **herramientas IT** (`tools/fase6-2-*`).

Estos tools/docs/tests **no se ejecutan** en Render (`render:build` / `render:start`); viajan en el repo pero no afectan runtime salvo que se invoquen manualmente.

### 1.4 Archivos de prueba / IT que no participan en producción

No entran en el runtime de Render (Jest no corre en build/start):

- `**/*.spec.ts`, `account-deletion.integration.spec.ts`, `fase6-2-it-fixtures.ts`
- `tools/fase6-2-*.ps1|mjs`, `tools/jest-unit-related.mjs`, `tools/guard-integration-database.mjs`, `tools/verify-integration-database-identity.mjs`
- Flags `ACCOUNT_DELETION_IT` / `COMMERCIAL_LEADS_IT` — **nunca** en env de producción

### 1.5 Cuatro migraciones nuevas (exactamente las validadas en PG IT)

Orden de aplicación previsto en prod (tras históricas pendientes):

1. `20261130120000_user_account_hard_delete`  
2. `20261130140000_bar_account_hard_delete`  
3. `20261130160000_commercial_leads`  
4. `20261130210000_bar_deletion_assistance`  

SHA-256 de `migration.sql` en el candidato (no modificar contenido):

| Migración | SHA-256 |
|-----------|---------|
| `…120000_user_account_hard_delete` | `E77625E91F397ED8F5018FB170F47EE305DB67E534BFD679BF7893E8F2899C2F` |
| `…140000_bar_account_hard_delete` | `69383E6D1C67549478E43343922308820909ADAA7177BEF575FF5CFDDDF1D8D4` |
| `…160000_commercial_leads` | `432BA2EE8513AF99A4263B09A926ED313178529825DBFFDA4EC78F4288132975` |
| `…210000_bar_deletion_assistance` | `C30EB384D1D0B58E0EC4985599F3E7F0DDEB266C5048DEE9C6137D44322E81AA` |

**Nota:** el delta vs `main` también incluye `20261020154500_unpublish_magazine_demo_seeds`. En IT formó parte del conjunto histórico aplicado (58 totales). Antes del deploy, verificar con la consulta RO de §4.3 si ya está en prod; si no, `migrate deploy` la aplicará **antes** de las cuatro de noviembre.

### 1.6 Riesgos de regresión

| Riesgo | Severidad | Mitigación |
|--------|-----------|------------|
| `ALTER chat_messages.sender_id` DROP NOT NULL (lock) | Media | Ventana corta; backup previo; health post-deploy |
| Hard-delete irreversible USER | Alta (producto) | Confirmación + password; sin pruebas reales en prod sin auth |
| BAR Stripe 409 vs APK sin assistance UI | Media (UX) | Mensaje Conflict genérico hasta APK con endpoint |
| Seed en cada arranque | Baja–media | `SKIP_DB_SEED=1` en primer deploy (recomendado) |
| Worker Storage borra objetos reales tras delete USER | Media | Esperado; no probar deletes reales sin auth |
| Magazine unpublish migration | Baja | Idempotente / datos demo |

### 1.7 Compatibilidad con infraestructura existente

| Componente | Compatible |
|------------|------------|
| Render `drinkquest-api` (Ohio, Node, Starter, Root vacío) | Sí — mismos `render:build` / `render:start` |
| Health `/api/v1/health` | Sin cambio de path |
| URLs `drinkquest-api.onrender.com` + `api.drinkquest.app` | Mantener ambas |
| `drinkquest-db` PostgreSQL 18 Ohio | Sí — migraciones validadas en PG 18.7 IT |
| Auto-Deploy off + branch `main` | Flujo: merge/push a `main` + **Manual Deploy** (Fase 6.3.2) |

---

## 2. Infraestructura Render (revisión; sin cambios Dashboard)

| Campo | Valor confirmado (brief) |
|-------|--------------------------|
| Servicio | `drinkquest-api` |
| Región | Ohio |
| Runtime | Node.js |
| Plan | Starter |
| Branch | `main` |
| SHA prod actual | `f0ef74e` |
| Root Directory | vacío |
| Build | `npm ci && npm run render:build` |
| Start | `npm run render:start` |
| Pre-Deploy | vacío |
| Auto-Deploy | **desactivado** |
| Health Check | `/api/v1/health` |
| URLs | `https://drinkquest-api.onrender.com` **y** `https://api.drinkquest.app` |

### 2.1 Comportamiento de scripts (código actual)

| Script | Efecto |
|--------|--------|
| `render:build` | `migrate:check` (archivos) → `prisma generate` → `nest build` → `build:seed`. **No** toca DB. |
| `render:start` → `scripts/render-bootstrap.mjs` | Preflight medallas RO → **`prisma migrate deploy`** → postcheck RO → **seed** (salvo `SKIP_DB_SEED=1`) → catalog sync (salvo `SKIP_CATALOG_SYNC=1`, `allowFailure`) → `node dist/main.js` |

### 2.2 Configuración más segura propuesta para el **primer** deploy (solo propuesta; no aplicar aún)

| Variable / ajuste | Valor propuesto | Motivo |
|-------------------|-----------------|--------|
| `SKIP_DB_SEED` | `1` | Evita seed en el arranque que también aplica migraciones; prod ya tiene admin/catálogo; seed ya validado como no destructivo pero omitirlo reduce superficie |
| `SEED_ADMIN_RESET_PASSWORD` | ausente / no `true` | Nunca resetear admin en deploy |
| `STRIPE_CANCEL_ENABLED` | ausente / `false` | Sin cancelación Stripe real |
| `STRIPE_CANCEL_IMPLEMENTED` | ausente / no `true` | Código no implementa cancel saliente |
| `BAR_HARD_DELETE_ALLOW_STRIPE_LINKED` | ausente | Mantener bloqueo BAR+Stripe |
| `ACCOUNT_DELETION_IT` / `COMMERCIAL_LEADS_IT` | **ausentes** | Solo IT |
| `SKIP_CATALOG_SYNC` | opcional `1` en primer arranque | Aún más conservador; sync ya es `allowFailure` |
| `CORS_ORIGINS` | ver §5 | Incluir web oficial **sin** quitar orígenes legítimos previos |
| Auto-Deploy | permanece **off** | Deploy solo manual |

Tras estabilizar 24–48 h: se puede dejar `SKIP_DB_SEED=1` de forma permanente (recomendado) o revaluar.

**No** se modifican scripts ni el Dashboard en esta fase.

---

## 3. Backup PostgreSQL de producción (`drinkquest-db`)

### 3.0 Respaldo realizado por el propietario (2026-12-01) — verificado estructuralmente

| Campo | Valor |
|-------|--------|
| Base | `drinkquest-db` |
| Plan | **Basic-256mb** |
| Punto | **2026-12-01 19:48 UTC** |
| PITR | **3 días** |
| Exportación lógica | Completada |
| Archivo | `2026-12-01T19_48Z.dir.tar.gz` |
| Tamaño | **384348** bytes |
| SHA-256 | `B94F659BA1A144D002097C8DC3E5D2AC1F1BEB1F86C8F4D11B8911840B1299B6` |
| Lectura tar | exit code **0** |
| Entradas totales | **65** |
| Archivos de datos | **61** |
| `toc.dat` | presente |
| Archivo verificación SHA-256 | guardado correctamente |
| Ubicación (fuera del repo) | `C:\Users\Beto\Documents\DrinkQuest_Backups` |

**Clasificación:** respaldo **verificado estructuralmente** (tar legible, TOC presente, hash registrado).  
**No** se afirma restauración completa de prueba en esta fase.  
El agente **no** accedió al contenido del respaldo.

### 3.1 Qué debe consultar el propietario (si el plan exacto es desconocido)

En Dashboard Render:

1. **Dashboard → `drinkquest-db` →** pestaña **Info** / **Plans** (o **Settings**): anotar plan (Free / Basic / Pro / etc.) y si aparece **Point-in-Time Recovery (PITR)** o **Daily backups**.  
2. Misma página → **Backups** / **Recovery** (nombre varía): listar puntos disponibles.  
3. **Info → Connections**: External Database URL (para `pg_dump` desde la máquina del propietario). **No pegar la URL en chats ni commits.**

### 3.2 Opciones típicas según plan (Render PostgreSQL)

| Capacidad | Free / temporales | Basic/Starter de pago | Pro+ |
|-----------|-------------------|------------------------|------|
| Snapshots / daily backups gestionados | Limitado o ausente | Suele haber backups automáticos | + PITR frecuente |
| PITR | No | Según plan | Sí (ventana documentada en UI) |
| `pg_dump` lógico por External URL | Siempre viable si hay URL externa | Sí | Sí |

**Instancia temporal IT (`drinkquest_integration_test`):** **prohibido** usarla para copiar/almacenar datos reales de producción.

### 3.3 Procedimiento recomendado de respaldo verificable (propietario)

**A. Snapshot/backup nativo Render (si el plan lo ofrece)**

1. `drinkquest-db` → **Backups** → crear backup manual si el botón existe, o anotar el último backup automático.  
2. Registrar: **fecha/hora UTC** del punto, tipo (manual/auto), ID/nombre del backup.  
3. Confirmar estado “Available” / “Completed”.

**B. Dump lógico verificable (recomendado además del nativo)**

Desde la sesión PowerShell del propietario (secretos solo en su entorno):

```powershell
# 1) Definir External URL de drinkquest-db (NO commitear)
# $env:PROD_DATABASE_URL = '<External Database URL de Render>'

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$out = "C:\Users\Beto\Documents\CarteraDespacho-backups\drinkquest-db-$stamp.dump"

# 2) Dump custom comprimido (requiere pg_dump 18.x compatible)
pg_dump --dbname="$env:PROD_DATABASE_URL" --format=custom --file="$out" --no-owner --verbose

# 3) Verificar integridad del archivo
pg_restore --list "$out" | Select-Object -First 40
(Get-Item $out).Length
Get-FileHash $out -Algorithm SHA256
```

Registrar: ruta local, tamaño bytes, hash SHA-256, hora UTC de fin.

### 3.4 Recuperación (solo si hace falta post-incidente)

1. **PITR / Restore Render:** UI de `drinkquest-db` → Restore a nuevo instance o según flujo del plan → actualizar `DATABASE_URL` del API **solo con autorización**.  
2. **`pg_restore`:** restaurar el `.dump` a una instancia **nueva** (nunca sobreescribir a ciegas). Validar conteos/tablas antes de apuntar el servicio.  
3. Redeploy del binario `f0ef74e` **no** deshace migraciones ni hard-deletes.

### 3.5 Riesgo de pérdida posterior al respaldo

Cualquier escritura **después** del timestamp del backup (nuevos usuarios, reservas, leads, deletes) **no** está en ese punto de recuperación. Minimizar actividad de escritura entre backup y fin del migrate deploy.

### 3.6 Consulta SOLO LECTURA — estado de migraciones en producción

Conectar con cliente SQL / `psql` a **External URL de `drinkquest-db`** (lectura):

```sql
-- Resumen
SELECT
  count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS applied_ok,
  count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS failed_pending
FROM "_prisma_migrations";

-- ¿Ya están las cuatro nuevas?
SELECT migration_name, finished_at, rolled_back_at
FROM "_prisma_migrations"
WHERE migration_name IN (
  '20261020154500_unpublish_magazine_demo_seeds',
  '20261130120000_user_account_hard_delete',
  '20261130140000_bar_account_hard_delete',
  '20261130160000_commercial_leads',
  '20261130210000_bar_deletion_assistance'
)
ORDER BY migration_name;

-- Fallidas sin resolver (debe ser 0 antes de deploy)
SELECT migration_name, started_at, finished_at, rolled_back_at
FROM "_prisma_migrations"
WHERE finished_at IS NULL AND rolled_back_at IS NULL;
```

**No** ejecutar `migrate deploy`, `migrate resolve`, ni seed contra producción en esta fase.

---

## 4. Variables de entorno (tabla exacta; sin secretos)

Preservar orígenes CORS ya legítimos en Render; **añadir** web oficial si faltan.  
Correo comercial previsto: `drinkquestapp@gmail.com`.  
**No** introducir variables de IT/pruebas.

| Nombre | Formato | Valor no sensible previsto | ¿Obligatoria? | Momento |
|--------|---------|----------------------------|---------------|---------|
| `CORS_ORIGINS` | CSV HTTPS | Lista **existente** + `https://drinkquest.app,https://www.drinkquest.app` (sin quitar legítimos; sin `*`) | Sí (prod) | Antes del Manual Deploy |
| `COMMERCIAL_LEADS_NOTIFY_TO` | email | `drinkquestapp@gmail.com` | Recomendada | Antes del deploy (default código = mismo) |
| `COMMERCIAL_LEADS_PRIVACY_VERSION` | string ≤64 | `2026-11-web` | Recomendada | Antes del deploy |
| `MAIL_ENABLED` | `true`/`false` | Mantener el valor **actual de prod** que ya pasa health mail | Sí operativa | No cambiar salvo incidente |
| `BAR_DELETION_ASSIST_NOTIFY_TO` | email | Opcional; si falta usa `COMMERCIAL_LEADS_NOTIFY_TO` | No | Opcional |
| `SKIP_DB_SEED` | `1` omitir | `1` en primer deploy | Fuertemente recomendada | Antes del primer start del candidato |
| `SKIP_CATALOG_SYNC` | `1` omitir | Opcional `1` primer arranque | No | Opcional |
| `STRIPE_CANCEL_ENABLED` | bool | `false` / ausente | Mantener off | Ahora y post-deploy |
| `STRIPE_CANCEL_IMPLEMENTED` | bool | ausente / no `true` | Mantener off | Ahora |
| `BAR_HARD_DELETE_ALLOW_STRIPE_LINKED` | `1` peligro | **Ausente** | No poner | Nunca en deploy rutinario |
| `SEED_ADMIN_EMAIL` | email | Solo si ya existe política de bootstrap; **no** cambiar a emails IT | No tocar si prod estable | — |
| `SEED_ADMIN_PASSWORD` | secreto | **No rotar** vía seed en este deploy | No usar | — |
| `SEED_ADMIN_RESET_PASSWORD` | `true` | **Ausente** | Prohibido en este deploy | — |
| `ACCOUNT_DELETION_IT` | `1` | **Ausente** | Prohibido | — |
| `COMMERCIAL_LEADS_IT` | `1` | **Ausente** | Prohibido | — |
| `DATABASE_URL` / JWT / Redis / Storage | existentes | **Sin cambio** en 6.3.1 | Sí | Ya en Render |
| Workers Storage / Subscription | N/A | Arrancan con `dist/main.js` (timers onModuleInit); no hay flag “enable workers” | Automático | Al start |

`NEXT_PUBLIC_API_BASE_URL` (web Static Site): **no habilitar** en esta fase.

---

## 5. Compatibilidad Android (solo lectura)

| Ítem | Valor |
|------|--------|
| Rama | `integration/android-account-deletion` |
| SHA | `64d8d5a` |
| versionCode / versionName | **12** / **2.0.2** |
| Repo path | `C:\Users\Beto\Documents\vesper` (app Android en raíz del monorepo) |

### 5.1 Hallazgos

| Tema | ¿APK 2.0.2 OK con backend candidato? |
|------|--------------------------------------|
| Login / refresh | Sí — sin cambio de contrato JWT; + revocación post-delete (401 esperado) |
| Reservas `userId` null | Sí — tests DTO `BarReservationDtoNullUserTest` |
| Chat `senderId` null | Sí — `senderId: String? = null` en DTOs + repo tolera blank |
| `POST …/delete` + `{deleted:true}` | Sí |
| `purgeStatus` | Sí — nullable; no afirma Stripe/storage completados |
| Cierre sesión post-delete | Sí — `logoutAfterAccountDeletion()` |
| BAR + Stripe → **409** | Parcial — `SafeApiCaller` mapea 409→`Conflict` (mensaje genérico). **No hay** cliente para `bar-deletion-assistance-request` en esta APK |
| Assistance BAR UX | No en 2.0.2 — requiere APK futura |

### 5.2 ¿Distribuir APK antes o después del deploy?

- **USER / login / chat / reservas:** la APK **actual (12 / 2.0.2)** puede operar **después** del deploy backend.  
- **BAR con Stripe:** verán error de conflicto al eliminar; no podrán solicitar assistance desde la app hasta una APK que exponga el endpoint.  
- **Recomendación:** desplegar backend primero; distribuir APK actualizada **después** (o en paralelo comunicado) cuando exista build con assistance. **No** bloquear el deploy de API por la APK de assistance.  
- **No** generar APK en Fase 6.3.1.

### 5.3 APK más antiguas que 2.0.2

Si algún tester tiene builds **sin** `senderId`/`userId` nullable o sin tolerar `purgeStatus`, hay riesgo de crash/parseo en chat/reservas tras migraciones. Mitigación: confirmar que testers usan **≥ 2.0.2 (versionCode 12)** antes del migrate deploy.

---

## 6. Riesgos operativos — clasificación

| Pendiente | ¿Bloqueante para 6.3.2? | Justificación |
|-----------|-------------------------|---------------|
| Cancelación real Stripe | **No** | Política consciente: BAR+Stripe permanece en **409** + assistance; flags off |
| Borrado físico S3/MinIO | **No** | Worker + outbox es el diseño; riesgo solo si se hacen deletes reales de prueba |
| Medallas/recompensas terceros (IT parcial) | **No** | Colección terceros validada; gap de medallas no bloquea migrate/API |
| E2E HTTP admin leads | **No** | Guard unitario + módulo admin presente; gap de e2e no impide deploy |
| Assistance BAR (backend) | **No** | Endpoint listo; UX Android incompleta (no bloquea API) |
| `SKIP_DB_SEED` | **No** (decisión ops) | Recomendado `1` en primer deploy; seed ya endurecido |
| Seguridad APK antiguas (&lt;12) | **Condicional** | Bloqueante **operativo** si testers no están en 2.0.2; no bloquea el merge en sí |
| Backup verificable prod | **Sí (pre-deploy)** | Obligatorio **antes** de Manual Deploy / migrate en 6.3.2 |
| Auto-Deploy off + SHA confirmado | **Sí (pre-deploy)** | Checklist 6.3.2 |
| Migraciones fallidas en prod | **Sí si aparecen** | Consulta RO §3.6 debe dar 0 failed |

**Bloqueo BAR+Stripe:** se mantiene. No cobros, cancelaciones, reembolsos ni eliminaciones reales en esta fase.

---

## 7. Plan exacto — futura Fase 6.3.2 (no ejecutar ahora)

1. Confirmar SHA desplegado actual en Render = `f0ef74e` (o documentar si cambió).  
2. Confirmar **Auto-Deploy desactivado**.  
3. Consulta RO migraciones prod (§3.6) — 0 fallidas; anotar cuáles de las 5 pendientes faltan.  
4. Generar backup verificable (§3.3) + registrar hash/hora UTC.  
5. Confirmar testers en Android **versionCode ≥ 12**.  
6. Integrar candidato a `main` (**solo con autorización 6.3.2**).  
7. Push autorizado a origin.  
8. Configurar env (§4), en especial `CORS_ORIGINS`, `SKIP_DB_SEED=1`, flags Stripe/BAR off.  
9. **Manual Deploy** del commit de `main`.  
10. Observar logs: `prisma migrate deploy` aplica pendientes (incl. cuatro validadas).  
11. Health Check `GET /api/v1/health` en **ambas** URLs; revisar logs start.  
12. Smoke tests no destructivos (health, login lectura, options CORS).  
13. Validaciones Android (login, chat, delete USER solo con cuenta ficticia **autorizada**).  
14. Activación web (`NEXT_PUBLIC_API_BASE_URL`) — **fase posterior**, no 6.3.1/6.3.2 inicial salvo auth explícita.

### 7.1 Operaciones que provocan reinicio / deploy

| Acción | Efecto |
|--------|--------|
| Manual Deploy | Build + nuevo start → **migrate deploy** + seed según env |
| Cambiar env vars en Render | Suele **reiniciar** el servicio → vuelve a correr `render:start` (¡otra vez migrate/seed!) |
| Activar Auto-Deploy + push a `main` | Deploy automático no deseado |
| Clear build cache + redeploy | Nuevo build/start |
| Restart only | Reejecuta start → migrate (no-op si al día) + seed salvo skip |

Por eso `SKIP_DB_SEED=1` y Auto-Deploy off son críticos.

### 7.2 Plan de recuperación

| Fallo | Acción |
|-------|--------|
| Build falla | Corregir en rama; **no** merge parcial; prod sigue en `f0ef74e` |
| Migrate falla a mitad | **No** redeploy a ciegas; inspeccionar `_prisma_migrations`; restore desde backup si schema inconsistente; `migrate resolve` solo con auth explícita |
| Seed falla (si no estaba skipped) | API puede no arrancar; poner `SKIP_DB_SEED=1` y redeploy/restart **tras** confirmar migraciones OK |
| Start / health 503 | Revisar DB/Redis/JWT/storage en logs; no borrar datos |
| Auth rota | Verificar JWT secrets intactos; revocación Redis |
| Android incompatible | Frenar pruebas de delete; distribuir APK ≥12; rollback **binario** no deshace NULL sender_id |
| Rollback binario a `f0ef74e` | Posible vía redeploy SHA viejo **solo si** migraciones son backward-compatible con ese binario; **no** revierte SQL ni hard-deletes; datos post-backup solo vía restore DB |

---

## 8. Acciones manuales del propietario (checklist)

- [x] Plan `drinkquest-db` = Basic-256mb; PITR 3 días.  
- [x] Backup lógico verificado estructuralmente (2026-12-01 19:48 UTC) — ver §3.0.  
- [ ] Ejecutar diagnóstico RO `tools/fase6-3-production-migrations-readonly.mjs` (Fase 6.3.2A) y pegar salida.  
- [ ] Confirmar Auto-Deploy off y SHA prod `f0ef74e`.  
- [ ] Preparar (sin aplicar aún) texto final de `CORS_ORIGINS` preservando legítimos + web.  
- [ ] Decidir `SKIP_DB_SEED=1` para el primer deploy (recomendado: sí).  
- [ ] Confirmar testers en APK 12 / 2.0.2.  
- [ ] Autorizar explícitamente merge/push/deploy (continuación 6.3.2).

### 8.1 Diagnóstico RO de migraciones (6.3.2A / 6.3.2B)

Herramienta: `tools/fase6-3-production-migrations-readonly.mjs`  
Solo usa `DRINKQUEST_PROD_READONLY_DATABASE_URL` (+ expected host/db/user). **No** lee `.env` ni `DATABASE_URL`.

**6.3.2B:** el primer RO reportó 21 checksum mismatches — **falsos positivos** por CRLF en working tree Windows vs blobs LF (ver `docs/FASE6_3_2B_CHECKSUM_AUDIT.md`). El comparador ahora usa checksum canónico (git blob / LF). **Despliegue suspendido** hasta re-RO con `checksum_mismatches=0`.

Comando PowerShell 5.1: ver `docs/FASE6_3_2A_PROD_MIGRATIONS_READONLY.md`.

---

## 9. Restricciones cumplidas en 6.3.1

Sin push, sin merge, sin modificar `main`, sin deploy Render, sin migrate/seed prod, sin cambios Android/web/Namecheap/`.env`/migraciones SQL, sin borrar PG temporal, sin contratar servicios, sin `NEXT_PUBLIC_API_BASE_URL`. Solo commits documentales locales.

---

## 10. Veredicto

Preparación 6.3.1 **lista**.  
Candidato de código validado en IT: `38e969b`; tip documental al cierre 6.2: `668f8dc`.  
**No iniciar 6.3.2** hasta autorización explícita del propietario tras backup + consulta RO de migraciones prod.
