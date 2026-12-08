# FASE 6.3.7C.4 / C.4.1 — Seguridad de eliminación de archivos R2 (`SEC-7A-09` storage)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7C.4` implementación + `6.3.7C.4.1` cierre local  
**Hallazgo:** `SEC-7A-09` — **solo componente storage / R2** (FCM ya cerrado en C.3.3)  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD baseline:** `3fbc612d6ef82c022191d396dd822cca1e42978a`  
**Estado:** **CERRADO Y COMITEADO LOCALMENTE** — sin migrate deploy, merge, push ni deploy.

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\AppData\Local\DrinkQuest\backups\fase6-3-7c4-backend-20261207-191901\` |
| Bundle | `backend.bundle` — `git bundle verify` OK |
| SHA-256 | `248748C4276DEB4730A67EAFF2A914CE96DA27F6CC6579A7FD3AAEB250DA8B26` |
| HEAD empaquetado | `3fbc612d6ef82c022191d396dd822cca1e42978a` |

Migración FCM `20261207200000_device_token_session_family` **preservada y no ejecutada**.

---

## 2. Matriz de propiedad y referencias

| Tipo | Dueño / ancla | Tabla / campo | Clase | ¿Antes se encolaba? | ¿Ahora? | Notas |
|------|---------------|---------------|-------|---------------------|---------|-------|
| Avatar usuario | `User` | `users.avatar_url` | Privado | Sí (URL scrape personal) | Sí | Prefijo `avatars/` |
| Feed propio | Autor | `feed_posts.image_key/url` | Privado | Sí | Sí | Se borra fila en wipe |
| Chat propio | Remitente | `chat_messages.image_* / audio_url` | Privado (hilo compartido) | Sí | Sí | Media anulada; sala de terceros intacta |
| `UploadAsset` | `owner_user_id` | `upload_assets.object_key` | Según `folder` | **No** (huérfano R2) | **Sí** (antes del wipe) | Titularidad por fila BD, no solo URL |
| Logo / banner BAR | Local soft-closed | `bars.logo_url` / `banner_url` | Comercial superviviente | No (correcto) | **No** (excluido) | Soft-close conserva refs |
| Promos / bebidas especiales / eventos / rooftop | `bar_id` | `image_url` | Comercial superviviente | No | **No** si aún referenciados | Archivados, no hard-delete |
| `UploadAsset` huérfano BAR | Owner BAR | `upload_assets` | Comercial propio no referenciado | No | **Sí** | Tras filtrar refs del bar |
| Arte medalla (`medals/` + proposal) | Admin / Restrict | `bar_medal_design_proposals` | Tercero / diseño | N/A | **No borrar fila ni R2** | wipe: `barMedalDesignProposals: { none: {} }` |
| Catálogo `Drink` / `GlobalEvent` | Sistema | image fields | Global | N/A | **Preservado** | Exclusión en collect + rechequeo worker |
| Objetos externos / URLs ajenas | — | — | Externo | Rechazados | Rechazados | `isAccountDeletionObjectKey` |

**Titularidad:** ledger `UploadAsset.ownerUserId` + `objectKey`; scrape URL solo `avatars|feed|chat`; keys canónicas `{folder}/{userId}/{uuid}` validan scope en worker.

---

## 3. Diseño transaccional

```
BEGIN
  advisory_xact_lock(userId)
  [BAR: closeCommercialSurface + subscription outbox]
  collectOwnedStorageKeys(userId[, barId])
  anonymizeChat / unlinkReservations
  wipeUserOwnedData   // UploadAsset sin propuestas Restrict
  enqueueKeys(tx, keys)  // PENDING; sin DeleteObject
  audit + user.delete
COMMIT
→ worker:
    claim atómico
    validar objectKey / scope formerUserId
    findLiveObjectKeyReference (UploadAsset + Drink/Bar/promo/feed/chat/…)
    DeleteObject (NoSuchKey = OK) → COMPLETED / backoff / ABANDONED
```

Garantías confirmadas C.4.1:

| Requisito | Cumplimiento |
|-----------|--------------|
| Captura antes de borrar UploadAsset | Sí |
| Jobs en la misma TX | Sí |
| Rollback sin eliminación física | Sí (no DeleteObject pre-COMMIT) |
| Protección compartidos / catálogo / BAR conservado | Collect + rechequeo worker |
| Validación objectKey (bucket implícito único) | Prefijos autorizados; path traversal/`://` rechazados |
| Sin borrado por coincidencia insegura de prefijo | Scope `{userId}` en keys canónicas |
| Idempotencia / reintentos / backoff / stale PROCESSING | Intactos |
| Objeto inexistente | 404/NoSuchKey → éxito |
| Trabajos duplicados | `@@unique([objectKey, reason])` + P2002 |

### Carrera referencia ↔ DeleteObject (C.4.1)

- **¿Puede aparecer una referencia nueva entre rechequeo PG y DeleteObject?** Sí, en teoría: no hay transacción distribuida PostgreSQL↔R2. Una lectura previa **no** es garantía de atomicidad.
- **Mitigaciones implementadas:** (1) keys de upload usan UUID → reasignación del mismo `objectKey` vía API normal es inviable; (2) rechequeo amplio de refs vivas inmediatamente antes de DeleteObject; (3) mismatch de scope `formerUserId` → ABANDONED.
- **Residual inherente:** ventana TOCTOU milisegundos tras el último `findFirst` y antes del éxito S3; no cerrable sin diseño lease/tombstone multi-sistema (fuera de C.4.1; ver pendientes E).

**Migración Prisma:** no requerida.

---

## 4. Archivos (commit storage)

1. `src/modules/uploads/utils/storage-key.util.ts` (+ spec)  
2. `src/modules/uploads/storage.service.ts`  
3. `src/modules/uploads/storage-deletion.service.ts` (+ spec)  
4. `src/modules/users/account-deletion.service.ts` (+ specs)  
5. `src/modules/users/bar-account-deletion.service.ts` (+ spec)  
6. `docs/FASE6_3_7C4_STORAGE_DELETION_SECURITY_FIX.md`  

---

## 5. Resultados de prueba (C.4.1)

| Suite | Resultado |
|-------|-----------|
| Focal storage/account-deletion | **58/58 PASS** |
| Regresión seguridad amplia | **401 PASS**, 11 omitidas |
| Suite completa | **741 PASS**, **13 FAIL** preexistentes (`bar-missions`), **11 omitidas** |
| `prisma validate` | **OK** |
| TypeScript (`tsc --noEmit`) | **PASS** |

---

## 6. Limitaciones y pendientes (`6.3.7E` / posteriores)

1. Concurrencia PostgreSQL real (locks + dos workers).  
2. Eliminación física R2 aislada (objeto sintético → 404).  
3. Referencias compartidas / salas (`chat_rooms.avatarUrl|coverUrl`).  
4. `adminDeactivateUser` sin outbox R2.  
5. `updateAvatar` sin purga del avatar previo.  
6. Huérfanos históricos pre-fix (sin limpieza masiva).  
7. Persistencia temporal en cachés CDN / contenido público.  
8. Ventana TOCTOU residual PG↔R2 (documentada arriba).

No se corrigen residuales fuera de alcance en este cierre.

---

## 7. Commit local

- Mensaje: `fix(security): safely enqueue owned storage assets for account deletion`
- Alcance exclusivo storage `SEC-7A-09`
- Sin merge / push / deploy / migrate deploy
- Commits FCM previos y migración FCM versionada preservados
