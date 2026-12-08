# FASE 6.3.7D.12.2 / D.12.3 — Lifecycle R2 (`SEC-7A-09`)

**Fecha:** 2026-12-08  
**Fases:** `6.3.7D.12.2` implementación · `6.3.7D.12.3` revisión adversarial + commit local  
**HEAD baseline (pre-commit):** `df129cdd9a47220c7d75aebef28ba52b96afab22`  
**Diseños:** D.12 + D.12.1 (alternativa C)  
**Estado D.12.3:** revisión adversarial **OK** → commit local exclusivo autorizado.

---

## 1. Respaldo

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\Documents\vesper\backups\fase6-3-7d122-backend-20261208-114342\` |
| Archivos | 15 (+ manifest) — verificado previo a D.12.3 |
| Acta D.7.1 | Dirty **fuera** del commit SEC-7A-09 |

---

## 2. Esquema y migración (no ejecutada)

### 2.1 Prisma

- Enum `StorageObjectLifecycleStatus`: `ACTIVE | PENDING_DELETE | DELETING | DELETED`
- Enum `StorageDeletionJobStatus` += `DEFERRED`
- Modelo `StorageObjectLifecycle` (`storage_object_lifecycles`): `objectKey` UNIQUE, tombstone sin PII

### 2.2 Migración

`prisma/migrations/20261208120000_storage_object_lifecycle_r2/migration.sql`

- Expand-only; **no** toca migraciones FCM/`DeviceToken`.
- Backfill SQL **comentado**.
- **No** se ejecutó `migrate deploy`.

### 2.3 Transiciones prohibidas

`markPendingDelete` / `markDeleted` / `ensureActiveOnUpload` / attach gate **nunca** hacen `DELETING|DELETED → ACTIVE`.

---

## 3. Garantías D.12.3 (adversarial)

### 3.1 Writers: assert + advisory lock + persistencia = misma TX

API: `runWithAttachGate(urls, write)` / `lockAndAssert(tx, url)`.

1. `$transaction`
2. Locks `pg_advisory_xact_lock(hashtext('storage-object:'+key))` en **orden lexicográfico**
3. `assertStorageObjectAttachable` bajo lock
4. Persistencia del writer
5. COMMIT libera locks (no antes de guardar refs)

Normalización: `canonicalStorageObjectKey` (key relativa o URL → misma key; query strip).

### 3.2 Matriz archivo / método / protección / TX

| Archivo | Método | Protección | TX compartida |
|---------|--------|------------|---------------|
| `users.service.ts` | `updateProfile` / `updateAvatar` | `runWithAttachGate` | Sí |
| `bars.service.ts` | `updateProfile` logo/banner | `runWithAttachGate` | Sí |
| `feed.service.ts` | `createPost` | `runWithAttachGate` | Sí |
| `chat.service.ts` | `createGroup` / `sendMessage` | `runWithAttachGate` | Sí |
| `promotion.service.ts` | create/update | `runWithAttachGate` | Sí |
| `special-drinks.service.ts` | create/update | `runWithAttachGate` | Sí |
| `special-drink-materialize.util.ts` | `materializeSpecialDrink` | `lockAndAssert` en TX admin | Sí (approve TX) |
| `venue-events.service.ts` | create/update | `runWithAttachGate` | Sí |
| `rooftop-packages.service.ts` | create/update | `runWithAttachGate` | Sí |
| `magazine.service.ts` | admin/Strong/ParaDate writes | `runWithAttachGate` | Sí |
| `global-events.service.ts` | create/update | `runWithAttachGate` | Sí |
| `admin-bar-medal-design-proposal.service.ts` | assign proposal | `runWithAttachGate` | Sí |
| `admin-bar-mission-medal.service.ts` | `setArtwork` | `runWithAttachGate` | Sí |
| `bar-medal-design-proposal-bar.service.ts` | `confirmDesignSelection` | `lockAndAssert` en TX existente | Sí |
| `bar-mission-medal.service.ts` | fork/clone artwork | `lockAndAssert` en TX | Sí |
| `uploads.controller.ts` | direct upload | `ensureActiveOnUpload` + lock en TX con `UploadAsset` | Sí |
| `uploads.controller.ts` | `deleteOwned` / register-fail | outbox `enqueueKeys` (sin DeleteObject directo) | Sí |

**Sin escritores API residuales sin gate.** SQL/Prisma Studio fuera de API — runbook ops.

### 3.3 Worker / R2

| Garantía | Estado |
|----------|--------|
| DELETING persistido antes de DeleteObject | Sí (`transitionToDeletingIfUnreferenced`) |
| R2 fuera de TX PG | Sí |
| Timeout ambiguo conserva DELETING | Sí (FAILED job; sin markDeleted) |
| Crash worker + requeue stale PROCESSING | Sí |
| Claims atómicos; workers concurrentes | Sí (`updateMany` count) |
| DEFERRED elegible + backoff | Sí |
| Refs activas → no DeleteObject | Scan bajo **mismo lock** que DELETING |
| Sin DeleteObject directo inseguro | `deleteOwned`/orphan → outbox; worker único DeleteObject |
| Sin DELETING/DELETED → ACTIVE | Código + tests |
| Tombstones sin PII | Solo objectKey/folder/status/timestamps/jobId |

### 3.4 `STORAGE_LIFECYCLE_ENFORCE=0`

- Writers: permite attach de `PENDING_DELETE` / legacy sin fila (rollback ops).
- **Siempre** rechaza `DELETING` y `DELETED` (no resucita; no attach tras borrado físico iniciado).
- Worker **ignora** el flag: sigue DEFERRED / DELETING / DeleteObject protocolo.
- Desactivar writers **no** re-habilita DeleteObject inseguro en uploads.

### 3.5 Despliegue / rollback (sin coexistencia incompatible)

1. Deploy **único** release con lifecycle + worker nuevo (todas las instancias).
2. Aplicar migración aditiva (fase ops; no en D.12.3).
3. Backfill ACTIVE desde `upload_assets` (script autorizado).
4. `STORAGE_LIFECYCLE_ENFORCE=1` solo con flota homogénea.
5. **No** mezclar workers viejos (DeleteObject sin DELETING) con writers nuevos.

Rollback:

- `STORAGE_LIFECYCLE_ENFORCE=0` → suaviza 409 en PENDING_DELETE.
- Tabla lifecycle permanece (expand-only).
- Jobs `DELETING` stuck → requeue; **nunca** volver a ACTIVE.
- Pausar worker si se revierte binario a build sin lifecycle.

Migración FCM preservada (ortogonal; no modificada).

---

## 4. Pruebas (D.12.3)

| Suite | Resultado |
|-------|-----------|
| Focales uploads/lifecycle/deletion/adversarial | **48 PASS** |
| Focales bar-missions/chat/feed/users/venue | **214 PASS** |
| Suite completa | **1005 PASS**, **0 FAIL**, **11 omitidas** |
| Prisma validate / generate | **PASS** |
| TypeScript (`tsc --noEmit`) | **PASS** |
| ESLint archivos modificados | **401 errores** reportados (casi todos `prettier/prettier` indent/CRLF en wrappers + deuda preexistente en `users.service.ts`); **sin `--fix`**; no se ocultan |

### Cobertura adversaria añadida

- Writer gate bajo TX real simulada (orden locks + persist)
- DELETING/DELETED hard-reject con enforce=0
- PENDING_DELETE soft con enforce=0
- Claves/URLs equivalentes
- Legacy sin fila
- Upload key DELETED no reusable
- still_referenced bajo lock → DEFERRED (compartido)
- Timeout R2 ambiguo
- Dos workers (claim 0)
- DEFERRED re-claim + recuperación
- Confirm/fork medal bajo lock (código + specs ctor)

### E/F pendientes (reales PG/R2 — fuera de esta fase)

1. Carrera writer↔worker multi-instancia staging.  
2. Timeout/404 R2 real con fila `DELETING`.  
3. Backfill + enforce en staging.  
4. Hard-delete USER/BAR end-to-end con tombstones.  
5. Inventario huérfanos `COMPLETED`+skipped históricos (sin reactivación masiva).  
6. Fallos PG reales bajo carga (unit cubre mocks).

---

## 5. Riesgos residuales aceptados

1. Legacy sin fila lifecycle: attach permitido hasta backfill.  
2. Sin 2PC PG↔R2 (DELETING fail-closed).  
3. Migración/backfill aún no aplicados en BD.  
4. `adminDeactivateUser` sin outbox (preexistente C.4).  
5. ESLint prettier debt no masivamente reformateada.

---

## 6. Commit local SEC-7A-09

**Mensaje:**

`fix(security): prevent R2 storage deletion race conditions with persistent object lifecycle`

**Excluido:** `docs/FASE6_3_7D7_DISTRIBUTED_RATE_LIMIT_SECURITY_FIX.md` (D.7.1), docs/tools de validación producción ajenos, secretos/`.env`.

**No** merge / push / deploy / migrate deploy.
