# FASE 6.3.7D.12.1 — Diseño definitivo lifecycle R2 (`SEC-7A-09`)

**Fecha:** 2026-12-08  
**Fase:** `6.3.7D.12.1` — diseño técnico definitivo (**sin implementación**)  
**Aprobación conceptual:** Alternativa **C** (lifecycle persistente + advisory locks)  
**Prerrequisito:** `docs/FASE6_3_7D12_R2_TOCTOU_SECURITY_DESIGN.md`  
**HEAD:** `df129cdd9a47220c7d75aebef28ba52b96afab22`  
**Estado:** propuesta lista para **autorización de implementación**; STOP aquí.

---

## 1. Respaldo D.12 — integridad

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\Documents\vesper\backups\fase6-3-7d12-backend-20261208-111358\` |
| Integridad D.12.1 | **match=14 mismatch=0** |
| Acta D.7.1 | Dirty **fuera** de futuros commits SEC-7A-09 |

---

## 2. Decisión de modelado

### 2.1 Enfoque elegido

**Nueva tabla canónica** `StorageObjectLifecycle` (mapa `storage_object_lifecycles`) como **única fuente de verdad** del ciclo de vida por `objectKey`.

| Opción | Decisión |
|--------|----------|
| Solo columnas en `UploadAsset` | **Rechazada** como única: existen refs solo-URL sin fila `UploadAsset` |
| Solo locks sin estado | **Rechazada** (D.12 alt. B insuficiente tras timeout R2) |
| Registry + outbox existente | **Aceptada** |

`UploadAsset` se **extiende** con espejo opcional `lifecycleStatus` (denormalizado) **o** se consulta siempre el registry; recomendación: **registry obligatorio**, espejo en `UploadAsset` opcional en P2 para UX admin.

`StorageDeletionJob` permanece como **outbox de trabajo**; el lifecycle es **política de attach/delete**.

### 2.2 Estados y transiciones

```text
                    (upload create / backfill)
                              │
                              ▼
                           ACTIVE
                              │
              enqueue delete / deleteOwned coordinado
                              │
                              ▼
                       PENDING_DELETE  ←── still_referenced (reintento)
                              │
              worker: 0 refs bajo lock; commit antes de R2
                              │
                              ▼
                           DELETING
                              │
              DeleteObject OK | NoSuchKey/404
                              │
                              ▼
                           DELETED   (terminal; objectKey no reutilizable)

Transiciones PROHIBIDAS:
  DELETING → ACTIVE
  DELETED  → ACTIVE | PENDING_DELETE | DELETING
  cualquier → ACTIVE excepto create inicial / backfill legacy
```

| Estado | Significado | Writers attach | Worker DeleteObject |
|--------|-------------|----------------|---------------------|
| `ACTIVE` | Usable | Permitido (si owner/scope OK) | No |
| `PENDING_DELETE` | Marcado para borrado; puede haber refs | **Rechazar** | No (aún puede haber refs) |
| `DELETING` | Intención firme; R2 en curso o incierto | **Rechazar** | Sí (idempotente) |
| `DELETED` | R2 confirmado o 404 tratado como gone | **Rechazar** | No-op / job COMPLETED |

**Regla crítica:** tras timeout ambiguo de DeleteObject, el registro **permanece en `DELETING`** (nunca vuelve a `ACTIVE`).

---

## 3. Propuesta Prisma (borrador — no aplicar)

```prisma
enum StorageObjectLifecycleStatus {
  ACTIVE
  PENDING_DELETE
  DELETING
  DELETED
}

enum StorageDeletionJobStatus {
  PENDING
  PROCESSING
  /// Refs aún presentes: reintentar sin perder el trabajo (reemplaza COMPLETED+skipped).
  DEFERRED
  COMPLETED
  FAILED
  ABANDONED
}

model StorageObjectLifecycle {
  id              String                        @id @default(uuid()) @db.Uuid
  /// Key canónica relativa: "{folder}/{ownerUserId}/{uuid}.ext" — UNIQUE, nunca reutilizable tras DELETED.
  objectKey       String                        @unique @map("object_key")
  status          StorageObjectLifecycleStatus  @default(ACTIVE)
  /// Titular de upload (no email). Null solo en backfill ambiguo legacy.
  ownerUserId     String?                       @map("owner_user_id") @db.Uuid
  /// Carpeta tipada (avatars|feed|chat|drinks|promotions|medals|…).
  folder          String
  pendingDeleteAt DateTime?                     @map("pending_delete_at")
  deletingAt      DateTime?                     @map("deleting_at")
  deletedAt       DateTime?                     @map("deleted_at")
  /// Correlación opcional con StorageDeletionJob.id más reciente.
  lastJobId       String?                       @map("last_job_id") @db.Uuid
  createdAt       DateTime                      @default(now()) @map("created_at")
  updatedAt       DateTime                      @updatedAt @map("updated_at")

  @@index([status, updatedAt])
  @@index([ownerUserId, status])
  @@map("storage_object_lifecycles")
}

model UploadAsset {
  // ... campos actuales ...
  /// Espejo opcional (P2). La autoridad es StorageObjectLifecycle.
  // lifecycleStatus StorageObjectLifecycleStatus @default(ACTIVE) @map("lifecycle_status")
}

model StorageDeletionJob {
  // ... campos actuales ...
  // status incluye DEFERRED
  // lastError puede ser still_referenced:<reason>
}
```

### 3.1 Relación entre entidades

| Entidad | Rol |
|---------|-----|
| `UploadAsset` | Ledger de metadata de upload (mime/size/owner); `objectKey` UNIQUE existente |
| `StorageObjectLifecycle` | Política ACTIVE/…/DELETED por key (incluye keys solo-URL) |
| `StorageDeletionJob` | Cola idempotente `(objectKey, reason)` para trabajo asíncrono |

Creación de upload: **misma TX** → `UploadAsset` + `Lifecycle ACTIVE`.  
Hard-delete: **misma TX** → wipe refs propias → `Lifecycle PENDING_DELETE` → `enqueueKeys`.  
Worker: claim job → (TX corta) `PENDING_DELETE`→`DELETING` si 0 refs → **COMMIT** → R2 → (TX corta) `DELETED` + job `COMPLETED`.

### 3.2 objectKey único y no reutilizable

- Formato canónico existente: `{folder}/{userId}/{uuid}.ext` (`storage-key.util.ts`).  
- `StorageObjectLifecycle.objectKey` **UNIQUE**.  
- Tras `DELETED`, un nuevo upload **debe** generar UUID nuevo; intentar insertar la misma key → rechazo P2002 / 409.  
- Normalización: strip `/` inicial, reject `..` y `://` en key (`isAccountDeletionObjectKey`).

### 3.3 Tombstones sin PII

Campos permitidos: `objectKey`, `ownerUserId` (UUID técnico), `folder`, timestamps, `lastJobId`, `status`.  
**Prohibido:** email, displayName, URL con query tokens, payloads de chat.  
Retención tombstone `DELETED`: **≥ 180 días** (configurable ops); no reutilizar key aunque se purge la fila (preferir **no borrar** filas DELETED en P1).

### 3.4 Archivos compartidos

DeleteObject solo si:

1. Lifecycle ∈ {`DELETING`} (transición ya hecha), y  
2. Scan ampliado de refs = **0**, y  
3. No hay `UploadAsset` vivo (o asset ya wiped / Restrict medals respetado).

Si `refCount>0` en `PENDING_DELETE`: job → `DEFERRED` + `nextAttemptAt` backoff; lifecycle **sigue** `PENDING_DELETE`.

---

## 4. Borrador SQL (documentación — no ejecutar)

```sql
-- Enums
CREATE TYPE "StorageObjectLifecycleStatus" AS ENUM (
  'ACTIVE', 'PENDING_DELETE', 'DELETING', 'DELETED'
);

ALTER TYPE "StorageDeletionJobStatus" ADD VALUE IF NOT EXISTS 'DEFERRED';

CREATE TABLE "storage_object_lifecycles" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "object_key" TEXT NOT NULL,
  "status" "StorageObjectLifecycleStatus" NOT NULL DEFAULT 'ACTIVE',
  "owner_user_id" UUID NULL,
  "folder" TEXT NOT NULL,
  "pending_delete_at" TIMESTAMPTZ NULL,
  "deleting_at" TIMESTAMPTZ NULL,
  "deleted_at" TIMESTAMPTZ NULL,
  "last_job_id" UUID NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "storage_object_lifecycles_object_key_key" UNIQUE ("object_key")
);

CREATE INDEX "storage_object_lifecycles_status_updated_at_idx"
  ON "storage_object_lifecycles" ("status", "updated_at");
CREATE INDEX "storage_object_lifecycles_owner_status_idx"
  ON "storage_object_lifecycles" ("owner_user_id", "status");

-- Backfill desde UploadAsset (sin PII)
INSERT INTO "storage_object_lifecycles" ("id", "object_key", "status", "owner_user_id", "folder")
SELECT gen_random_uuid(), ua."object_key", 'ACTIVE', ua."owner_user_id",
       split_part(ua."object_key", '/', 1)
FROM "upload_assets" ua
ON CONFLICT ("object_key") DO NOTHING;
```

> Migración Prisma formal + `IF NOT EXISTS` / expand-only se autorizará en fase de implementación. **D.12.1 no crea ni ejecuta migraciones.**

---

## 5. Coordinación y recuperación

### 5.1 Advisory lock canónico

```text
lock_id = hashtext('storage-object:' || canonicalObjectKey)   -- int4
API:    pg_advisory_xact_lock(lock_id)   -- solo dentro de TX cortas de transición
```

No usar session locks de larga duración. **Nunca** mantener TX PG abierta durante `DeleteObject`.

### 5.2 Orden global de locks

1. `pg_advisory_xact_lock('account-delete:' || userId)` — si el flujo es hard-delete de cuenta.  
2. Por cada `objectKey` tocado: `storage-object:{key}` en **orden lexicográfico** de `objectKey`.  
3. Claim de `StorageDeletionJob` (updateMany status) **antes** de pedir lock de objectKey en el worker, o bajo el mismo orden documentado en código para evitar deadlock job↔key.  
4. Prohibido: adquirir `storage-object:B` luego `storage-object:A` si `A < B`.

### 5.3 Normalización objectKey / publicUrl

Función única (extender `storage-key.util.ts`):

1. Si ya es key relativa válida → canonical.  
2. Si URL → `extractOwnedObjectKey` con prefijos de cuenta.  
3. Si no parseable → **rechazar attach** (fail-closed) cuando enforce=on.  
4. Comparar refs en scan con `urlReferencesObjectKey` canónico (evitar `contains` ambiguo en P2).

### 5.4 Scan completo de referencias (ampliado)

Además del set C.4.1 actual:

| Incluir | Campo(s) |
|---------|----------|
| `ChatRoom` | `avatarUrl`, `coverUrl` |
| Magazine (editorials / tipologías) | `imageUrl` |
| `BarMissionMedalVersion` | `artworkUrl`, `artworkAssetId` → join `UploadAsset` |
| `BarMedalDesignProposal` | `imageUrl` / `artworkAssetId` |
| Existentes | UploadAsset, Drink, User.avatar, Bar logo/banner, Promo, Special, Venue, Rooftop, GlobalEvent, Feed, ChatMessage |

### 5.5 Protocolo worker (sin TX larga)

```text
1) claim job → PROCESSING
2) TX1 + lock(key):
     assert lifecycle in (PENDING_DELETE, DELETING)
     scan refs
     if refs>0:
        job=DEFERRED; commit; return
     if lifecycle=PENDING_DELETE → set DELETING, deletingAt=now
     commit   // libera lock
3) FUERA de TX: storage.deleteObject(key)
4) TX2 + lock(key):
     on success|404: lifecycle=DELETED; job=COMPLETED
     on hard error: job=FAILED (lifecycle permanece DELETING); backoff
```

### 5.6 Writers — gate obligatorio

Antes de persistir cualquier URL/key:

```text
canonical = normalize(urlOrKey)
TX + lock(key):
  row = lifecycle[key] or create ACTIVE if upload-create path
  if status != ACTIVE → abort 409 storage_object_not_attachable
  write entity field
commit
```

`deleteOwned`: **no** borrar `UploadAsset` + R2 directo. Encolar mismo protocolo (`PENDING_DELETE` + job reason `user_upload_delete`).

### 5.7 Escritores que el diseño NO puede proteger solos

| Superficie | Mitigación residual |
|------------|---------------------|
| SQL manual / Prisma Studio | Runbooks; sin API gate |
| Scripts `tools/*` / seeds | Actualizar tools en fase impl o documentar peligro |
| Clientes con URL externa (no R2 DQ) | Ya rechazada por normalize; fuera de lifecycle |
| Caché CDN / Android disk cache | Eventual; no seguridad de attach server |
| Worker **viejo** pre-lifecycle en paralelo | Ver §7.3 (bloqueo deploy) |
| Bypass admin raw updates | Code review + buscar `.$executeRaw` |

---

## 6. Inventario archivo / método — escritores a instrumentar

### 6.1 Escritores mutadores (prioridad P0)

| Archivo | Método / zona | Campo |
|---------|---------------|-------|
| `uploads.controller.ts` | `direct` | crea `UploadAsset` + lifecycle ACTIVE |
| `uploads.controller.ts` | `deleteOwned` | → flujo coordinado (dejar de borrar R2 directo) |
| `users.service.ts` | `updateProfile` / `updateAvatar` | `User.avatarUrl` |
| `bars.service.ts` | `updateProfile` | `logoUrl`, `bannerUrl` |
| `feed.service.ts` | `createPost` | `FeedPost.imageUrl` |
| `chat.service.ts` | `sendMessage` | `imageUrl`, `audioUrl` |
| `chat.service.ts` | create/update group | `ChatRoom.avatarUrl`, `coverUrl` |
| `promotion.service.ts` | create/update | `BarPromotion.imageUrl` |
| `special-drinks.service.ts` | create/update | `imageUrl` |
| `special-drink-materialize.util.ts` | `materializeSpecialDrink` | `Drink.imageUrl` |
| `venue-events.service.ts` | create/update | `imageUrl` |
| `rooftop-packages.service.ts` | create/update | `imageUrl` |
| `magazine.service.ts` | create/update | `imageUrl` |
| `global-events.service.ts` | create/update | `imageUrl` |
| `admin-bar-medal-design-proposal.service.ts` | upsert | `artworkAssetId` / `imageUrl` |
| `admin-bar-mission-medal.service.ts` | `setArtwork` | `artworkAssetId`, `artworkUrl` |
| `account-deletion.service.ts` | hard-delete TX | PENDING_DELETE + enqueue |
| `bar-account-deletion.service.ts` | hard-delete TX | idem |
| `storage-deletion.service.ts` | `processClaimed` | DELETING / DELETED / DEFERRED |

### 6.2 Lectores / mappers (P1 — solo lectura; sin gate)

Mappers DTO, feeds, leaderboard, QR, reservations, friends, place-visits, etc. **No escriben** refs; no requieren lock. Sí deben tolerar 404 de media borrada.

---

## 7. Migración, coexistencia y rollback

### 7.1 Datos existentes

| Paso | Acción |
|------|--------|
| M1 expand | Crear enum + tabla + índice; **ADD VALUE** `DEFERRED` |
| M2 backfill | `UploadAsset` → lifecycle ACTIVE |
| M3 opcional | Job offline: escanear URL columns → upsert ACTIVE si key parseable y ausente |
| M4 code | Deploy writers gate + worker nuevo (flag `STORAGE_LIFECYCLE_ENFORCE=1`) |
| M5 | Prohibir workers antiguos (ver abajo) |

Impacto filas: O(n) `upload_assets` (típicamente acotado); sin rewrite de User/Bar.

### 7.2 Coexistencia con migración FCM pendiente

| Tema | Análisis |
|------|----------|
| Tablas FCM / `DeviceToken.familyId` / fid | **Ortogonal**; no comparten filas con lifecycle |
| Migraciones Prisma | Deben ir en **migrations separadas**; orden: no importa funcionalmente si ambas expand-only |
| Deploy | Puede hacerse en releases distintos; lifecycle no bloquea FCM ni viceversa |
| Riesgo | Evitar squashing de migraciones mezcladas en un solo archivo opaco |

### 7.3 Prevención de workers antiguos incompatibles

1. Feature flag / env `STORAGE_LIFECYCLE_ENFORCE` leída al `onModuleInit`.  
2. Si enforce=1 y código no conoce `DELETING`/`DEFERRED` → **no arrancar** worker (fail fast).  
3. Rolling Render: desplegar **solo** instancias con build nuevo antes de activar enforce; o activate enforce en el mismo release que el worker nuevo.  
4. Jobs `COMPLETED` con `skipped_still_referenced:*` históricos: script one-shot → `DEFERRED` o re-enqueue (fase impl).

### 7.4 Despliegue seguro entre versiones

```text
vN (solo schema+backfill, enforce=0) →
vN+1 (código dual: escribe lifecycle, worker nuevo, enforce=0, métricas) →
vN+2 (enforce=1) →
monitor DELETING stuck / DEFERRED
```

### 7.5 Rollback seguro

| Situación | Acción |
|-----------|--------|
| enforce=1 problemas | `STORAGE_LIFECYCLE_ENFORCE=0` (writers dejan de rechazar; worker puede seguir marcando estados) |
| Schema | **No** drop inmediato; expand-only reversible operativamente |
| DELETING stuck | Ops: requeue jobs; nunca ACTIVE |
| Código viejo tras rollback binario | Debe coexistir con tabla nueva (ignorar columnas) |

---

## 8. Matriz adversaria (impl + E/F)

| # | Caso | Esperado |
|---|------|----------|
| 1 | Attach URL durante `PENDING_DELETE` | 409 |
| 2 | Attach durante `DELETING` | 409 |
| 3 | Attach tras `DELETED` | 409 |
| 4 | Hard-delete + writer concurrente | Writer pierde o key no ACTIVE |
| 5 | still_referenced | `DEFERRED`, lifecycle `PENDING_DELETE` |
| 6 | Shared avatar+promo | No DeleteObject hasta 0 refs |
| 7 | Timeout R2 | Queda `DELETING`; reintento; no ACTIVE |
| 8 | 404 R2 | `DELETED` + COMPLETED |
| 9 | Crash entre DELETING y R2 | Stale job → reintento idempotente |
| 10 | Dos workers | Un claim; un paso DELETING |
| 11 | `deleteOwned` con ref viva | DEFERRED / bloqueo |
| 12 | Medal Restrict | No PENDING_DELETE destructivo indebido |
| 13 | ChatRoom / Magazine | Cubiertos en scan |
| 14 | Reuso objectKey | P2002 / rechazo |
| 15 | Multi-replica Render | Sin deadlock (orden keys) |
| 16 | enforce=0 → 1 | Sin attach a keys ya PENDING_DELETE |

**E/F pendientes:** carrera real PG+R2 staging; inventario huérfanos; carga multi-instancia; verificar no regresión Android upload/delete cuenta.

---

## 9. Compatibilidad Android / web

| Contrato | Impacto |
|----------|---------|
| Upload directo + respuesta `publicUrl` | Sin cambio si ACTIVE |
| PATCH avatar/logo con URL propia ACTIVE | Sin cambio |
| Reuso de media de cuenta borrada | Nuevo `409` — caso anómalo |
| Delete cuenta | Outbox eventual igual; posibles 409 si client reusa URL mid-delete |
| Web admin magazine/global | Mismos gates servidor |

No requiere store release bloqueante si clients no reutilizan URLs de usuarios eliminados.

---

## 10. Riesgos residuales

1. Escritores omitidos en el inventario → attach bypass (mitiga code search + tests).  
2. Falsos positivos/negativos del scan `contains` (mitiga match canónico P2).  
3. Keys legacy no parseables → no entren al registry (job inventario E/F).  
4. Sin 2PC PG↔R2 — aceptado; `DELETING` fail-closed.  
5. `adminDeactivateUser` sin outbox — sigue pendiente de alcance product.  
6. CDN/cache cliente — eventual consistency visual.

**Ninguna vulnerabilidad bloqueante nueva** se introduce solo con este diseño; el residual TOCTOU actual **permanece** hasta implementación.

---

## 11. Pendiente pre-deploy (no corregir ahora)

### 11.1 `no-floating-promises` (D.11.1)

| # | Ubicación |
|---|-----------|
| 1 | `src/main.ts:135` |
| 2 | `src/modules/auth/auth.service.ts:117` |
| 3–7 | `src/sockets/chat.gateway.ts` :270, :271, :273, :298, :344 |

### 11.2 Otros

- TOCTOU R2: **este diseño** awaiting impl auth.  
- E/F Stripe/PG races.  
- Acta D.7.1 dirty fuera de commits.

---

## 12. Criterios de aceptación de una futura implementación

1. Schema + backfill expand-only aplicados.  
2. Todos los escritores P0 (§6.1) con gate.  
3. Worker con `DELETING` pre-R2 y sin TX abierta en R2.  
4. `deleteOwned` coordinado.  
5. Scan ampliado.  
6. `DEFERRED` en still_referenced (no COMPLETED skip).  
7. Tests adversariales §8 verdes en CI.  
8. Suite **≥ 982 PASS**, 0 FAIL, 11 omitidas (o justificado).  
9. Documentar flag enforce y runbook rollback.

---

## 13. Solicitud de autorización

**Diseño definitivo Alternativa C listo.**  
Próximo paso **no iniciado:** fase de implementación (schema/migración + gates + worker) bajo autorización explícita.

**No** modificar `schema.prisma`, código, Render, ni ejecutar migraciones en D.12.1.
