# Informe de cierre — Fase 2.1.1

Validación de integridad y seguridad de eliminación definitiva USER.  
**Producción no fue modificada.** Migración no aplicada. Sin push, deploy, DNS, Android ni web.

Fecha: 2026-11-30.

---

## 1. Hallazgos y severidad

| ID | Severidad | Hallazgo | Estado |
|----|-----------|----------|--------|
| H1 | Alta | Si `markRevoked` tenía éxito y la TX PostgreSQL fallaba, el usuario activo quedaba en denylist hasta TTL | **Corregido**: `clearRevoked` tras fallo de TX (solo si `revokeArmed`) |
| H2 | Alta | Outbox sin claim atómico: riesgo de doble borrado/carrera multi-instancia | **Corregido**: `PENDING/FAILED → PROCESSING` + requeue stale |
| H3 | Media | Fallos de storage sin backoff / sin estado terminal | **Corregido**: backoff + `ABANDONED` + cierre de auditoría |
| H4 | Media | `BarReservationDto.userId` Android es `String` no-null; JSON `null` podía romper Gson/NPE | **Corregido backend**: mapper `userId ?? ''` |
| H5 | Media | Reports donde el eliminado era *reporter* se pierden por `ON DELETE CASCADE` (no SetNull) | **Aceptado** (privacidad del reporter); documentado |
| H6 | Media | Intervalo migración aplicada + backend viejo: hard-delete fallaría por FKs NOT NULL; backend nuevo sin migración también falla | **Mitigado por orden de despliegue** (ver §11) |
| H7 | Baja | `clearRevoked` best-effort: si Redis falla al limpiar tras TX fallida, bloqueo residual hasta TTL (~20m) | Residual |
| H8 | Baja | URLs públicas de objetos pueden seguir resolviendo hasta que el outbox purgue; CDN/caché no versionado documentado | Residual |
| H9 | Baja | Android: preferencia geofence/DataStore no se resetea explícitamente en wipe; sesión sí se limpia | Residual (solo lectura Android) |
| H10 | Baja | Jobs `COMPLETED`/`ABANDONED` sin job de limpieza automática (retención 90d recomendada) | Residual / ops |
| H11 | Info | `formerUserId` (UUID) **no es anónimo**: correlacionable con logs/backups | Documentado |
| H12 | Info | Pruebas de concurrencia con mocks ≠ integridad real PostgreSQL | Suite IT preparada, no ejecutada |

---

## 2. Correcciones implementadas

1. Rollback de denylist (`clearRevoked`) si falla la transacción tras armar revocación.
2. Outbox: claim `PROCESSING`, stale requeue (5m), backoff exponencial, `ABANDONED`, cierre de auditoría también tras abandonos.
3. Mapper de reservas: `userId` vacío en vez de `null` para APK existente.
4. Tests unitarios ampliados para los caminos anteriores.
5. Suite/docs de integración PostgreSQL aislada (no ejecutada).

---

## 3. Archivos modificados / añadidos

- `backend/src/modules/users/account-deletion.service.ts`
- `backend/src/modules/users/account-deletion.service.spec.ts`
- `backend/src/modules/users/account-deletion.concurrency.spec.ts`
- `backend/src/modules/users/account-deletion.integration.spec.ts` *(nuevo, skip sin flag)*
- `backend/src/common/auth/access-revocation.service.ts` *(ya fail-open + clearRevoked)*
- `backend/src/common/auth/access-revocation.service.spec.ts`
- `backend/src/modules/uploads/storage-deletion.service.ts`
- `backend/src/modules/uploads/storage-deletion.service.spec.ts`
- `backend/src/modules/reservations/mappers/reservation.mapper.ts`
- `backend/prisma/migrations/20261130120000_user_account_hard_delete/migration.sql`
- `backend/prisma/schema.prisma` *(enums PROCESSING/ABANDONED, nextAttemptAt)*
- `backend/docs/ACCOUNT_DELETION_INTEGRATION.md`
- `backend/docs/ACCOUNT_DELETION_VALIDATION_2_1_1.md` *(este informe)*
- `backend/docs/ACCOUNT_DELETION_USER.md` *(referencias)*

---

## 4. Validación Prisma

Migración `20261130120000_user_account_hard_delete`:

| Relación | Cambio |
|----------|--------|
| `bar_reservations.user_id` | nullable + `ON DELETE SET NULL` |
| `qr_sessions.scanned_by_id` | `ON DELETE SET NULL` |
| `chat_messages.sender_id` | nullable + `ON DELETE SET NULL` |
| `reports.target_user_id` | `ON DELETE SET NULL` |
| Cascades restantes | Progreso/social/feed/tokens/reporter reports → Cascade (wipe explícito previo o delete en cascada) |
| Tablas nuevas | `account_deletion_audits`, `storage_deletion_jobs` |

Compatibilidad esquema viejo → nuevo: columnas pasan a aceptar NULL; lecturas antiguas que asumen NOT NULL en app deben usar shims (reservas).  
Consultas backend de chat ya tipan `senderId: string | null` y serializan “Usuario eliminado”.  
**No aplicada a producción.**

Riesgo ventana migración↔deploy: ver §11.

---

## 5. Validación Redis y WebSockets

| Escenario | Comportamiento |
|-----------|----------------|
| Redis caído en `markRevoked` | Fail-open; eliminación continúa; JWT cae por ausencia de user en DB |
| Denylist OK + TX falla | `clearRevoked` |
| TX OK + publish disconnect falla | Handler local aún corre; otras instancias cortan en próximo JWT/WS check vía denylist o user missing |
| Multi-instancia WS | Pub/sub `auth:force_disconnect` + denylist |
| Ops durante eliminación | Tras `markRevoked`, JWT/WS rechazan; advisory lock serializa deletes |
| TTL denylist expira | Usuario hard-deleted: `JwtStrategy` → user not found. Soft-delete admin: `deletedAt` |
| Redis reinicia | Igual: DB es fuente de verdad post-delete |

Garantías: eliminación fallida no debe bloquear injustificadamente (salvo H7). Eliminado no recupera acceso por TTL/Redis restart.

---

## 6. Validación outbox

- Keys filtradas por prefijos `avatars/`, `feed/`, `chat/` (`isPersonalObjectKey`).
- Unique `(object_key, reason)` → idempotencia de enqueue.
- `deleteObject` idempotente ante NotFound/NoSuchKey; rechaza keys no personales.
- Claim multi-instancia + stale PROCESSING.
- Persistencia en PG: sobrevive reinicios.
- Reintentos con backoff; terminal `ABANDONED` + log error.
- Nuevo registro mismo email → nuevo `userId`; keys antiguas no se reasignan (UUID en path típico).
- URLs antiguas pueden existir hasta purga (H8). Sin evidencia de versionado S3 en código; asumir bucket sin versionado + posible CDN cache TTL.

---

## 7. Compatibilidad Android (solo lectura)

| Área | Conclusión |
|------|------------|
| `ChatMessageDto.senderId` | `String?` — OK con null |
| REST→domain | `senderId.orEmpty()` — OK |
| WS `optString("senderId")` | null JSON → `""` — OK |
| `sender.id` null + “Usuario eliminado” | `UserSearchResultDto.id` nullable — OK |
| `BarReservationDto.userId` | **no-null**; backend envía `""` — evita crash |
| `deleted: true` | `Map<String, Any?>` — ignora campos extra |
| `purgeStatus` | Ignorado (retrocompatible) |
| Sesión | `logoutAfterAccountDeletion` → wipe local + `clearSession` |
| Geofences/prefs | Wipe no resetea geofence DataStore (H9); sin crash esperado |
| Deserialización APK actual | Sin fallo esperado tras shim reservas; chat nullable ya soportado |

---

## 8. Pruebas unitarias ejecutadas

```
npx jest --testPathPattern="account-deletion|access-revocation|storage-deletion|storage-key" --runInBand
```

**5 suites PASS, 35 tests PASS** (1 skipped = integración sin `ACCOUNT_DELETION_IT`).  
`npx prisma generate` + `npx nest build` → exit 0.

---

## 9. Pruebas de integración preparadas / ejecutadas

- Preparadas: `account-deletion.integration.spec.ts` + `docs/ACCOUNT_DELETION_INTEGRATION.md`.
- **No ejecutadas** (sin DB PostgreSQL aislada autorizada).

---

## 10. Requisitos para PostgreSQL pendientes

Ver `docs/ACCOUNT_DELETION_INTEGRATION.md`:

1. PostgreSQL 14+ aislado (no prod).
2. `DATABASE_URL` hacia esa instancia.
3. `npx prisma migrate deploy`.
4. `ACCOUNT_DELETION_IT=1`.
5. `npx jest --testPathPattern=account-deletion.integration --runInBand`.
6. Redis/Storage efímeros o mocks según escenario.

---

## 11. Estrategia revisada de despliegue y rollback

1. **Respaldo PostgreSQL** completo antes de migrate.
2. **Orden**: (a) backup → (b) `migrate deploy` → (c) deploy backend nuevo → (d) verificar Redis + worker outbox + health.
3. **Compatibilidad**: migración es *expand* (nullable + tablas nuevas). Backend viejo puede convivir brevemente **si no ejecuta hard-delete** (ruta antigua o feature off). Backend nuevo **requiere** migración aplicada.
4. **Prevención destructiva en transición**: no habilitar/anunciar eliminación USER hasta backend nuevo sano; o feature-flag si se añade después.
5. **Validar Redis y Storage** post-deploy (ping + deleteObject de key de prueba no productiva).
6. **Rollback de binario**: redeploy del binario anterior **no** revierte usuarios ya hard-deleted ni objetos ya borrados del bucket. Solo detiene el nuevo código.
7. **Rollback de esquema**: revertir FKs/nullability es delicado; preferir forward-fix. Restaurar backup **reintroduce PII eliminada** — riesgo legal/privacidad; no tratarlo como “undo” de una eliminación de usuario.
8. Irreversibilidad: comunicar en privacidad y UX.

---

## 12. Riesgos pendientes

- H7, H8, H9, H10.
- Suite IT real no corrida.
- Reports del reporter (H5).
- Jobs abandonados requieren alerta operativa (objetos pueden quedar).
- Backups históricos pueden contener PII de usuarios ya eliminados.

### Auditoría / privacidad (síntesis)

| Tabla | Datos | Retención recomendada |
|-------|-------|------------------------|
| `account_deletion_audits` | `formerUserId`, status, timestamps | **90 días** (soporte Play/incidentes); luego purge |
| `storage_deletion_jobs` | object_key, formerUserId?, status, errors | **90 días** post-COMPLETED/ABANDONED |

`formerUserId` es necesario para correlacionar outbox↔auditoría y soporte; **no** es anónimo. Incluir en aviso de privacidad: eliminación irreversible, retención técnica de UUID y keys, backups, y que el email liberado no restaura progreso.

---

## 13. Confirmación

- Producción **no** modificada.
- Migración **no** aplicada a prod.
- Sin push, deploy Render, DNS, cambios Android/web.
- Fase 2.2 **no** iniciada.

**Fin Fase 2.1.1 — a la espera de autorización.**
