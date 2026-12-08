# FASE 6.3.7D.12 — Diseño de protección TOCTOU R2 (`SEC-7A-09` residual)

**Fecha:** 2026-12-08  
**Fase:** `6.3.7D.12` — **solo diagnóstico y diseño** (sin implementación / sin commit)  
**Hallazgo:** `SEC-7A-09` componente storage — residual documentado en C.4 / C.4.1  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD:** `df129cdd9a47220c7d75aebef28ba52b96afab22`  
**Estado:** diseño entregado; **STOP** antes de implementar.

---

## 1. Respaldo previo verificado

| Propiedad | Valor |
|-----------|-------|
| Directorio | `C:\Users\Beto\Documents\vesper\backups\fase6-3-7d12-backend-20261208-111358\` |
| Contenido | `uploads/*` clave, `account-deletion` / `bar-account-deletion`, `package.json`, `schema.prisma` |
| Archivos | **14** (+ manifest SHA-256) |
| Nota | Acta D.7.1 dirty **fuera** de cualquier commit futuro |

---

## 2. Confirmación del riesgo

### 2.1 Qué ya mitiga C.4 / C.4.1

| Mitigación | Efecto |
|------------|--------|
| Outbox `StorageDeletionJob` en la **misma TX** que wipe | Sin jobs si rollback PG |
| DeleteObject **solo post-COMMIT** | No borra R2 dentro de la TX de cuenta |
| `objectKey` con UUID + scope `formerUserId` | Reduce colisiones / borrado cruzado |
| Claim atómico PENDING/FAILED → PROCESSING | Multi-instancia worker |
| `findLiveObjectKeyReference` pre-DeleteObject | Reduce (no elimina) ventana |
| NoSuchKey/404 → éxito | Idempotencia ante reintentos |
| Stale PROCESSING → FAILED (5 min) | Recuperación tras crash worker |

### 2.2 Residual TOCTOU (confirmado)

```
Worker:
  claim PROCESSING
  → findLiveObjectKeyReference(key)     // t0: “sin refs”
  → ████ GAP ████  (PG y R2 no son un solo sistema atómico)
       Escritor concurrente puede re-apuntar URL/publicUrl existente
       a User/Bar/Feed/Chat/Promo/… (clients envían URL libre)
  → DeleteObject(key)                   // t1: objeto aún “vivo” en PG posible
  → mark COMPLETED
```

**Una segunda consulta no es solución definitiva** (ya existe y deja el gap).  
**No hay atomicidad distribuida PostgreSQL ↔ R2.**

### 2.3 Carreras adicionales (alcance real)

| Carrera | Severidad | Notas |
|---------|-----------|-------|
| Hard-delete outbox ↔ writer de URL | **Alta** | Residual SEC-7A-09 canónico |
| `UploadsController.deleteOwned` sin rechequeo | **Alta** | Metadata PG borrada → R2 best-effort; puede romper refs supervivientes |
| `skipped_still_referenced:*` → COMPLETED | **Media** | Si luego la ref desaparece, **huérfano** sin re-enqueue |
| Huecos en `findLiveObjectKeyReference` | **Media** | No mira `ChatRoom.avatarUrl/coverUrl`, Magazine*, `BarMissionMedalVersion.artwork*` |
| `adminDeactivateUser` sin outbox R2 | **Media** | Soft path sin purga (doc C.4 §6) |
| Avatar update sin purga del previo | **Baja/Media** | Huérfanos pre-delete |

---

## 3. Inventario lectores / escritores

### 3.1 Escritores (crean o reasignan referencias)

| Área | Path (repr.) | Campos | Forma |
|------|--------------|--------|-------|
| Upload create | `uploads.controller.ts` `direct` | `UploadAsset.objectKey`, `publicUrl` | objectKey + URL |
| Upload delete | `uploads.controller.ts` `deleteOwned` | borra fila + R2 | **sin** live-ref check |
| Avatar USER | `users.service.ts` | `User.avatarUrl` | URL |
| Branding BAR | `bars.service.ts` | `logoUrl`, `bannerUrl` | URL |
| Feed | `feed.service.ts` | `FeedPost.imageUrl` | URL |
| Chat msgs | `chat.service.ts` | `imageUrl`, `audioUrl` | URL |
| Chat rooms | `chat.service.ts` | `ChatRoom.avatarUrl`, `coverUrl` | URL |
| Promos / special / venue / rooftop | services respectivos | `imageUrl` | URL |
| Drink materialize | `special-drink-materialize.util.ts` | `Drink.imageUrl` | URL (copia) |
| Magazine / global events | services admin | `imageUrl` | URL |
| Medallas | admin medal / proposal | `artworkAssetId`, `artworkUrl`, `imageUrl` | id + URL |

### 3.2 Lectores (previos a borrado físico)

| Path | Símbolo | Cobertura |
|------|---------|-----------|
| `account-deletion.service.ts` | `collectOwnedStorageKeys` | avatar/feed/chat/UploadAsset; exclusiones BAR + Drink/GlobalEvent |
| `storage-deletion.service.ts` | `findLiveObjectKeyReference` | UploadAsset, Drink, User, Bar, Promo, Special, Venue, Rooftop, GlobalEvent, Feed, ChatMessage |
| Wipe medallas | filtro Restrict proposals | Evita borrar `UploadAsset` con proposal |

### 3.3 Hard-delete USER / BAR (orden actual)

**USER:** advisory `account-delete:{userId}` → collect → wipe → `enqueueKeys` → audit → `user.delete` → COMMIT → worker.  
**BAR:** advisory + billing → close commercial (conserva URLs) → collect (resta medios supervivientes) → wipe titular → soft-close owner null → enqueue → COMMIT → worker.

### 3.4 Locks existentes

| Lock | Cubre | No cubre |
|------|-------|----------|
| `pg_advisory_xact_lock(account-delete:{userId})` | Serializa hard-delete del mismo user | Writers de URL, worker R2, uploads |
| Claim `updateMany` job | Doble claim worker | Attach de refs a objectKey |
| TX collect+wipe+enqueue | Consistencia PG del outbox | DeleteObject remoto |

---

## 4. Alternativas comparadas

### A — Estado persistente / tombstone de objeto

**Idea:** ciclo de vida en PG (`ACTIVE` → `PENDING_DELETE`/`TOMBSTONED` → `DELETED`) por `objectKey` (extender `UploadAsset` y/o ledger de keys referenciadas). Writers **rechazan** attach si tombstoned. Worker solo DeleteObject si tombstone + 0 refs.

| Pros | Contras |
|------|---------|
| Coordinación multi-instancia vía PG | Requiere schema + migración |
| Recuperable tras crash | URLs “libres” sin fila UploadAsset necesitan ledger o normalización |
| Compatible con outbox actual | No atómico con R2; hace el gap **seguro** (fail-closed en writers) |

### B — Locks coordinados eliminación ↔ todos los escritores

**Idea:** advisory/row locks por `objectKey` (o hash) adquiridos por writers al attach y por worker en delete.

| Pros | Contras |
|------|---------|
| Sin (o mínimo) schema nuevo | Debe tocar **todos** los escritores (fácil omitir uno) |
| Serializa attach vs delete | Contención; timeouts; deadlocks si orden malo |
| | No cubre timeout ambiguo R2 ni re-link post-unlock sin estado |

### C — Combinación (recomendada)

Tombstone/lifecycle (**A**) + locks de corta duración en la transición crítica (**B** acotado) + ampliación del rechequeo + cola de reintento si `still_referenced` (no COMPLETED terminal).

| Pros | Contras |
|------|---------|
| Defensa en profundidad | Más diseño/migración |
| Writers fail-closed sin “segunda query” como único control | Implementación multi-PR |
| Worker idempotente + recuperación clara | Requiere disciplina de contratos Android (URLs) |

---

## 5. Diseño recomendado (C)

### 5.1 Principios

1. **Fail-closed en writers:** no se crea referencia nueva a un `objectKey` en `PENDING_DELETE` / `TOMBSTONED` / `DELETED`.  
2. **Fail-closed en delete:** no DeleteObject si hay refs vivas **o** si el tombstone no está asentado.  
3. **PG es fuente de verdad de intención**; R2 es efecto eventual idempotente.  
4. **No** asumir commit conjunto PG+R2.  
5. **No** tratar un segundo `findLive*` como cierre del residual.  
6. **Keys UUID** se mantienen; se **prohíbe** reutilizar `objectKey` tras tombstone.  
7. Ampliar cobertura de refs (ChatRoom, Magazine, medal artwork) en el mismo diseño.

### 5.2 Modelo de estado (esquema propuesto — **no aplicar en D.12**)

Opción preferida (mínima invasión):

```text
UploadAsset.status: ACTIVE | PENDING_DELETE | DELETED
(+ deletedAt, deleteRequestedAt, deleteJobId?)

ObjectKeyLease / StorageObjectRegistry (para keys referenciadas solo por URL
sin fila UploadAsset, o unificar todas las keys en registry):
  objectKey PK
  status ACTIVE | PENDING_DELETE | DELETED
  refCount opcional o “presence via queries”
```

Para URLs legacy sin `UploadAsset`: al enqueue, **asegurar fila registry** (upsert) en la misma TX que el job.

> D.12 **no** modifica `schema.prisma` ni crea migraciones. Esto es requisito de una fase de implementación autorizada.

### 5.3 Orden de locks (implementación futura)

1. **Hard-delete cuenta:** conservar `pg_advisory_xact_lock(account-delete:{userId})` (como hoy).  
2. **Por objectKey (worker / writer):**  
   - Tomar advisory `storage-object:{hash(objectKey)}` (xact o session corta).  
   - Writer: si status ≠ ACTIVE → rechazar attach (409/400).  
   - Worker: ACTIVE→PENDING_DELETE → re-scan refs **bajo el mismo lock** → si refs>0 revertir o diferir → si 0, DeleteObject → DELETED.  
3. **Orden global anti-deadlock:** siempre `account-delete` (si aplica) **antes** que `storage-object:*`; entre objectKeys, orden lexicográfico del key.  
4. **Nunca** lock R2 (no existe); tras DeleteObject, solo entonces marcar DELETED.

### 5.4 Flujos

**Enqueue (hard-delete, misma TX):**  
collect keys → para cada key: upsert registry/UploadAsset `PENDING_DELETE` → `enqueueKeys` (idempotente).

**Writer (upload confirm / update URL):**  
resolver objectKey desde URL o id → lock key → si no ACTIVE, abort → escribir ref → commit.

**Worker:**  
claim job → lock key → verificar PENDING_DELETE → live-ref scan **ampliado** →  
- refs>0: status job `FAILED`/`DEFERRED` con `still_referenced` (**reintento**, no COMPLETED terminal)  
- refs=0: `DeleteObject` →  
  - éxito / 404: mark DELETED + job COMPLETED  
  - error red/timeout ambiguo: job FAILED (reintento); **no** mark DELETED  
  - si R2 borró pero PG falló al mark: reintento → 404 = OK

**deleteOwned (upload user):**  
mismo protocolo (tombstone + live-ref); **eliminar** el camino “delete metadata luego R2 best-effort sin rechequeo”.

### 5.5 Archivos compartidos / multi-ref

- Una key compartida (avatar + promo, special→Drink, etc.): DeleteObject solo con **cero** refs en el scan ampliado.  
- BAR soft-close: keys aún en logo/promo **no** pasan a PENDING_DELETE (como collect actual).  
- Medallas Restrict: no tombstone destructivo mientras exista proposal/artwork vivo.  
- ChatRoom / Magazine: incluir en scan y en writers gate.

### 5.6 Recuperación

| Fallo | Comportamiento |
|-------|----------------|
| Crash worker en PROCESSING | Stale requeue (ya existe) + re-evaluación tombstone |
| PG down mid-job | FAILED + backoff; sin DeleteObject o idempotente |
| R2 timeout ambiguo | FAILED; reintento; 404 ⇒ COMPLETED |
| Instancia múltiple | Claim job + advisory por key |
| `still_referenced` | Reintento diferido hasta que refs=0 o abandono auditado (no “COMPLETED skip” silencioso) |
| Rollback hard-delete | Sin PENDING_DELETE ni jobs (misma TX) |

### 5.7 Compatibilidad legacy / Android / web

| Tema | Diseño |
|------|--------|
| Clients envían `publicUrl` | Gate server-side por objectKey extraído; Android **sin** cambio de contrato si el URL ACTIVE sigue aceptándose |
| URLs antiguas sin UploadAsset | Registry upsert en enqueue + extractOwnedObjectKey |
| Reutilización de key | Prohibida tras PENDING_DELETE/DELETED (UUID nuevos en upload ya lo favorecen) |
| Rollback feature | Flag `STORAGE_TOMBSTONE_ENFORCE=0` temporal: log-only en writers (solo si se autoriza en impl.); default enforce |
| Web/Android delete cuenta | Contratos actuales de outbox preservados; latencia R2 sigue eventual |

### 5.8 Garantías (objetivo post-impl)

| Garantía | Sí/No |
|----------|-------|
| Sin nuevas refs durante eliminación autorizada (key tombstoned) | **Sí** (fail-closed writers) |
| Sin DeleteObject con refs activas (bajo lock + scan) | **Sí** (best-effort fuerte; no 2PC) |
| Multi-instancia | **Sí** (claim + advisory) |
| Archivos compartidos | **Sí** (scan ampliado) |
| Worker crash / reintentos idempotentes | **Sí** |
| PG o R2 fallo parcial seguro | **Sí** (estados explícitos) |
| Timeout DeleteObject ambiguo | **Sí** (no DELETED hasta confirmación/404) |
| Atomicidad distribuida PG+R2 | **No** (explícitamente fuera de alcance) |

### 5.9 Limitaciones residuales post-diseño

1. Cliente malicioso con URL de **otro** usuario ACTIVE sigue siendo problema de **autorización de attach** (ownership), no solo TOCTOU — debe seguir validándose scope/owner en writers (complementario).  
2. Scan por `contains: key` puede tener falsos positivos; preferir match canónico de objectKey/publicUrl.  
3. Objetos nunca registrados (escritura histórica bypass) requieren job de inventario offline (E/F).  
4. Sin 2PC real: ventana existe pero **no es explotable** si writers respetan tombstone.

---

## 6. Cambios de esquema (futuro — no en D.12)

| Cambio | Motivo |
|--------|--------|
| `UploadAsset.status` (+ timestamps) **o** tabla `StorageObjectRegistry` | Tombstone multi-instancia |
| Posible índice por `objectKey` en registry | Locks/lookups |
| Ajuste semántica `StorageDeletionJob` (`DEFERRED` / no COMPLETED en still_referenced) | Evitar huérfanos |

**Migración (plan):** expand-only → backfill ACTIVE → deploy código enforce → (opcional) constrain.  
**Rollback:** desactivar enforce por flag; estados PENDING_DELETE permanecen inocuos si writers ignoran flag.

---

## 7. Matriz de pruebas adversariales (impl futura)

| # | Escenario | Esperado |
|---|-----------|----------|
| 1 | Hard-delete USER + attach avatar URL concurrente a key encolada | Attach **rechazado**; R2 borrable tras 0 refs |
| 2 | Hard-delete + promo update con misma publicUrl | Rechazo o defer delete |
| 3 | Worker DeleteObject con ref Drink materializada | Skip/defer; no COMPLETED silencioso |
| 4 | Dos workers mismo job | Un solo claim; un DeleteObject lógico |
| 5 | Crash tras DeleteObject antes de mark DELETED | Reintento → 404 → COMPLETED |
| 6 | Timeout R2 | FAILED; sin DELETED; reintento |
| 7 | `deleteOwned` con logo BAR aún apuntando | Bloqueo |
| 8 | BAR soft-close: logo no encolado | Sin tombstone destructivo |
| 9 | Medal proposal Restrict | Asset no PENDING_DELETE destructivo |
| 10 | ChatRoom cover URL | Cubierto por scan/writer gate |
| 11 | Magazine imageUrl | Cubierto |
| 12 | Shared key avatar+feed | Delete solo a refcount 0 |
| 13 | Reuso objectKey tras DELETED | Upload nuevo UUID; attach old key rechazado |
| 14 | Rollback TX hard-delete | Sin jobs ni tombstones |
| 15 | Multi-instancia advisory | Sin deadlock (orden keys) |

**Validaciones reales pendientes E/F:** carrera real PG+R2 en staging; inventario de huérfanos; carga multi-replica Render.

---

## 8. Compatibilidad Android / web

- Contratos de upload directo y delete de cuenta **sin** cambio de payload si el servidor sigue aceptando `publicUrl` ACTIVE.  
- Errores nuevos solo si se intenta reutilizar media de cuenta en borrado (`4xx` claro).  
- No requiere release móvil bloqueante si los clients no reutilizan URLs de usuarios borrados (caso anómalo).

---

## 9. Pendiente previo al despliegue — ESLint `no-floating-promises` (D.11.1)

Registrados como **revisión P0 de fiabilidad** (no corregidos en D.12; no bloquean este diseño):

| # | Ubicación |
|---|-----------|
| 1 | `src/main.ts:135` |
| 2 | `src/modules/auth/auth.service.ts:117` |
| 3 | `src/sockets/chat.gateway.ts:270` |
| 4 | `src/sockets/chat.gateway.ts:271` |
| 5 | `src/sockets/chat.gateway.ts:273` |
| 6 | `src/sockets/chat.gateway.ts:298` |
| 7 | `src/sockets/chat.gateway.ts:344` |

---

## 10. Plan de fases posteriores (no autorizadas aquí)

| Fase | Contenido |
|------|-----------|
| D.12.x diseño OK | Este documento |
| D.13 (futuro) | Schema + migración expand-only + registry/tombstone |
| D.14 | Writers gate + deleteOwned alineado + scan ampliado |
| D.15 | Worker under lock + DEFERRED still_referenced + tests adversariales |
| E/F | Staging real R2/PG multi-instancia |

---

## 11. Restricciones cumplidas (D.12)

- Sin modificar main / Android / web / infra / Render vars.  
- Sin servicios reales, sin backend local, sin uploads/deletes R2 reales.  
- Sin cambios a `schema.prisma`, sin migraciones, sin código productivo.  
- Sin commit / merge / push / deploy.  
- Hardenings D.1–D.11 y pendientes E/F preservados.  
- Acta D.7.1 no incluida en commit (no hay commit).

---

## 12. Decisión

**Riesgo TOCTOU residual SEC-7A-09: confirmado y acotado.**  
**Diseño recomendado: Alternativa C (tombstone/lifecycle + locks por objectKey + scan ampliado + reintentos no terminales).**  
**Implementación: no iniciada — awaiting autorización explícita de fase siguiente.**
