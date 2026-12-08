# FASE 6.3.7C.3.1 — Diseño de vinculación FCM por sesión (`familyId`)

**Fecha:** 2026-12-07  
**Fase:** `6.3.7C.3.1` — Solo auditoría y diseño (sin implementación)  
**Precedente:** `6.3.7C.3` (`SEC-7A-09` FCM parcial) — working tree **sin commit**, HEAD `bb1acb9`  
**Rama:** `feature/backend-security-hardening`  
**Android de referencia:** `2.0.6` (`versionCode 16`) — solo lectura  
**Estado:** **DISEÑO DOCUMENTADO** — sin cambios de código, schema, migraciones ni commit.

---

## 1. Contexto y veredicto ejecutivo

| Pregunta | Respuesta |
|----------|-----------|
| ¿`DeviceToken` puede llevar `familyId`? | **Sí** (propuesta nullable + índices). |
| ¿El backend obtiene `fid` del JWT en el registro FCM actual de Android 2.0.6? | **Sí**, en access tokens emitidos tras SEC-7A-19 (`issueTokens` siempre pone `fid`). El cliente **no** envía `fid` en el body; basta el Bearer que ya usa. |
| ¿Requiere cambios Android para el camino feliz? | **No** para registrar con `fid` desde JWT. Opcional más adelante: enviar `fcmToken` en logout (defensa si unregister falla). |
| ¿Se puede resolver **completamente** solo desde backend? | **Casi**: registro + revocación individual/global + filtro de envío. Residual: filas **legacy** sin familia y access **sin** `fid` (ventana legacy); no inventar asociaciones. Mensajes **ya entregados** no se retractan. |
| ¿Implementar ahora? | **No** — este documento solo diseña. Conservar C.3 intacto. |

---

## 2. Evidencia actual (código)

### 2.1 Emisión JWT

`AuthService.issueTokens` firma access con `fid: family` y refresh con `fid` + `type: 'refresh'`. La familia es `RefreshToken.familyId` (UUID).

### 2.2 Validación

`JwtStrategy.validate` extrae `payload.fid`, comprueba denylist Redis de sesión y existencia de refresh activo (`familyId` + `userId` + no revocado). Devuelve `JwtPayload` con `fid?: string`.

Access **sin** `fid` (legacy residual): sigue pudiendo autenticar si `sv` coincide; **no** hay chequeo de familia → `user.fid` queda `undefined`.

### 2.3 Registro FCM Android 2.0.6

- API: `POST /notifications/device-tokens` con Bearer + body `{ token, platform? }`.
- Controller hoy: solo `user.sub` → `registerDeviceToken(userId, token, platform)`.
- **Hueco de diseño:** `user.fid` ya puede estar en el request user y **no se usa**.

### 2.4 Modelo actual

```text
DeviceToken(userId, token UNIQUE, platform)
RefreshToken(userId, familyId, …)   ← sin FK hacia DeviceToken
```

---

## 3. Propuesta Prisma (no aplicar)

```prisma
model DeviceToken {
  id        String   @id @default(uuid()) @db.Uuid
  userId    String   @map("user_id") @db.Uuid
  token     String   @unique
  platform  String   @default("android")
  /// Familia de sesión (RefreshToken.familyId / JWT fid). Null = legacy pre-binding.
  familyId  String?  @map("family_id") @db.Uuid
  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@index([familyId])
  @@index([userId, familyId])
  @@map("device_tokens")
}
```

### Campos e índices

| Elemento | Motivo |
|----------|--------|
| `family_id UUID NULL` | Binding opcional; legacy sin inventar familia |
| `INDEX (family_id)` | Logout individual: `DELETE WHERE family_id = :fid` |
| `INDEX (user_id, family_id)` | Envío / purge por usuario+familia |
| Sin FK formal a `refresh_tokens` | Varias filas refresh por familia a lo largo de la rotación; la familia es el ancla, no una fila concreta |

**No** se propone `UNIQUE (user_id, family_id)` estricto de entrada: un dispositivo suele un token, pero conviene permitir reemplazo atómico del mismo `token` (UNIQUE global de `token` se mantiene).

---

## 4. Relación con RefreshToken y rotación

| Evento | Efecto sobre `DeviceToken.familyId` |
|--------|-------------------------------------|
| Login / issueTokens | Nueva o misma `family`; registro FCM posterior escribe ese `fid` |
| Refresh (rotación) | **Misma** `familyId` → FCM permanece válido sin re-bind |
| Logout individual | Revoca refresh de la familia + (propuesto) `DELETE device_tokens WHERE family_id = fid` |
| Logout-all / password / rol | Ya (C.3) `DELETE WHERE user_id = …`; sigue correcto |
| Access sin `fid` | No escribir familia inventada; ver política §6 |

---

## 5. Flujos propuestos (futura implementación)

### 5.1 Registro (`POST /notifications/device-tokens`)

```text
Android 2.0.6 → Bearer access (con fid) + { token, platform }
Controller → registerDeviceToken(userId, token, platform, familyId?: user.fid)
```

Política recomendada:

1. Si `user.fid` presente: upsert por `token`; set `userId`, `platform`, `familyId = fid`.
2. Si `user.fid` ausente (access legacy): **no inventar** familia.
   - Opción A (estricta): `400` / exigir re-login para obtener access con `fid`.
   - Opción B (transición): upsert con `familyId = null` (legacy) + métrica; envío trata null como “solo tras validar userId” hasta re-registro.
3. Reasignación entre cuentas: mismo `token` UNIQUE → actualizar `userId` + `familyId` del caller (como hoy, más familia).

**Android:** sin cambio de body. Tras deploy backend, el próximo `registerNow()` (login/sync/onNewToken) rellena `familyId`.

### 5.2 Unregister / logout individual

| Capa | Comportamiento propuesto |
|------|---------------------------|
| Cliente 2.0.6 | Sigue `unregisterNow()` (token) — compatible |
| Servidor logout | Además: `deviceToken.deleteMany({ userId, familyId: stored.familyId })` usando el `fid` del refresh revocado (**sin** exigir fcmToken en body) |
| Defensa extra (opcional, fase posterior) | `LogoutDto.fcmToken?` si Android lo envía |

Así la revocación individual **sí** queda garantizable en backend cuando el registro previo dejó `familyId` poblado.

### 5.3 Envío (`FcmService.sendToUser`)

Antes de `sendEachForMulticast`:

1. Cargar tokens del `userId`.
2. **Validar familia activa** (propuesto):
   - Si `familyId` NOT NULL: exigir refresh activo para `(userId, familyId)` (misma query que JwtStrategy) **o** no estar en denylist Redis de sesión.
   - Si `familyId` IS NULL (legacy): política de transición — (a) no enviar, o (b) enviar solo hasta TTL de gracia documentado, luego exigir re-registro.
3. No loguear token completo (mantener C.3).

### 5.4 Concurrencia

| Carrera | Mitigación de diseño |
|---------|----------------------|
| register vs logout-all | TX / advisory lock por `userId` (patrón auth existente); deleteMany luego register del nuevo login gana |
| register vs logout individual | delete por `familyId`; register de otra familia no se borra |
| send vs revoke | Validación de familia activa en el momento del send; filas borradas → findMany vacío |
| Dos registers mismo token | UNIQUE `token` + upsert atómico |

### 5.5 Sesiones revocadas

- Access con `fid` revocado ya falla en `JwtStrategy` → no hay registro autenticado con esa familia.
- Filas FCM huérfanas de familia revocada: purge en logout; envío filtra por refresh activo.

---

## 6. Estrategia de migración (compatible / reversible)

### 6.1 SQL conceptual (no ejecutar)

```sql
-- Up (reversible)
ALTER TABLE device_tokens
  ADD COLUMN family_id UUID NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS device_tokens_family_id_idx
  ON device_tokens (family_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS device_tokens_user_id_family_id_idx
  ON device_tokens (user_id, family_id);

-- Down
DROP INDEX IF EXISTS device_tokens_user_id_family_id_idx;
DROP INDEX IF EXISTS device_tokens_family_id_idx;
ALTER TABLE device_tokens DROP COLUMN IF EXISTS family_id;
```

### 6.2 Datos legacy

| Aspecto | Decisión de diseño |
|---------|-------------------|
| Filas existentes | Quedan con `family_id = NULL` |
| Asociación inventada a alguna familia | **Prohibido** |
| Invalidación segura | Opción recomendada al activar filtro de envío: **dejar de enviar** a `family_id IS NULL` tras periodo de gracia **o** `DELETE` masivo de legacy en ventana de mantenimiento (pérdida temporal de push hasta re-registro) |
| Recuperación | Automática al login/sync Android (`scheduleRegister` / `registerNow`) con access que ya trae `fid` |
| Reautenticación | No obligatoria si la sesión actual tiene access/`fid` válido; basta refresh + re-register FCM |
| Pérdida temporal de notificaciones | Sí, para dispositivos que no re-registren tras el corte de legacy |
| Despliegue gradual | 1) Migración nullable (no cambia comportamiento) → 2) Backend escribe `fid` en register → 3) Logout borra por familia → 4) Send filtra familias activas / deja de servir NULL |
| Rollback app | Android 2.0.6 sigue funcionando (ignora columnas nuevas) |
| Rollback esquema | `DROP COLUMN family_id` tras desplegar backend que no la lea/escriba |

### 6.3 Compatibilidad Android con sesiones existentes

1. Usuario con sesión activa post-SEC-7A-19: access ya tiene `fid` → primer `registerDeviceToken` post-deploy rellena familia.
2. Access legacy sin `fid` (raro, ≤15m residual histórico): hasta refresh, registro sin familia o rechazo según política A/B.
3. No hace falta nueva versión de APK para el binding JWT→`familyId`.

---

## 7. Distinción de notificaciones

| Estado | Efecto del diseño |
|--------|-------------------|
| **Ya enviadas / entregadas al SO** | No retractables (FCM). El binding no las borra de la bandeja. |
| **Pendientes en tránsito FCM** | Fuera de control tras `sendEachForMulticast` OK; collapse keys existentes siguen siendo la única mitigación de UI. |
| **Futuras** | Solo tokens con familia activa (y/o legacy según fase) reciben push. |

Notificaciones **in-app** (`notifications` table) son ortogonales: no dependen de `DeviceToken.familyId`.

---

## 8. ¿Resoluble completamente desde el backend?

| Capacidad | Backend solo | Notas |
|-----------|--------------|-------|
| Bind registro ↔ `fid` | **Sí** | Leer `user.fid` del JWT; Android sin cambio de body |
| Logout individual borra FCM de esa sesión | **Sí** (tras registros con `familyId`) | Usa `familyId` del refresh revocado |
| Logout-all / password / rol | **Ya (C.3)** | Purge por `userId` |
| No enviar a sesión revocada | **Sí** | Validar familia activa al enviar |
| Garantizar unregister si app muere mid-logout | **Parcial** | Mitigado por delete server-side por `familyId` en logout; sin registro previo con familia → residual C.3 |
| Retractar pushes ya mostrados | **No** | Limitación FCM |
| Backfill legacy → familia | **No sin inventar** | Solo re-registro |

**Conclusión:** el hueco de C.3 (logout individual sin vínculo) **sí** se puede cerrar mayormente en backend + migración nullable, **sin** cambio obligatorio de Android 2.0.6, siempre que se acepte política explícita para filas `family_id IS NULL`.

---

## 9. Riesgos

1. Enviar a legacy `NULL` tras logout individual de un dispositivo que nunca re-registró → push fantasma (mitigar: no enviar a NULL).
2. Borrar todos los legacy de golpe → silencio de push hasta re-register (comunicar / gracia).
3. Access sin `fid` + política estricta → fallo temporal de registro FCM hasta refresh.
4. Desplegar filtro de envío antes de poblar `familyId` → caída de push (orden de fases §6.2).
5. Índice `CONCURRENTLY` vs migraciones Prisma estándar — planificar en ventana o usar Prisma migrate con SQL custom.

---

## 10. Plan de pruebas (fase de implementación futura)

### Unit / integración

1. Register con JWT+`fid` → fila con `familyId`.
2. Register sin `fid` → política A o B documentada.
3. Refresh rota access → mismo `familyId` en re-register.
4. Logout individual → borra solo FCM de esa familia; otra familia intacta.
5. Logout-all / changePassword / reset / setUserRole → purge user.
6. Send no incluye familias revocadas ni (si aplica) `NULL`.
7. Reassign token cuenta A→B actualiza `userId`+`familyId`.
8. Concurrencia register/logout (locks).
9. No logs de token completo.

### Físicas multi-dispositivo (`6.3.7E/F`)

1. Dos devices: logout A corta push A; B sigue.
2. Tras migrate+deploy: legacy deja de recibir (si política no-NULL) hasta re-login/register.
3. Kill app en logout A: servidor igual borra por `familyId`.
4. Rollback columna: backend previo sigue OK.

---

## 11. Relación con implementación C.3 (preservar)

| C.3 actual | C.3.1 diseño |
|------------|--------------|
| Purge FCM en logoutAll/password/rol (TX) | Se mantiene |
| Logout individual sin `deleteMany` FCM | Se sustituye **en fase futura** por delete por `familyId` |
| Register reasigna `userId` | Se extiende con `familyId` desde JWT |
| Sin migración | Migración **propuesta**, no creada ni ejecutada aquí |

Working tree C.3 **sin commit** permanece; este acta es solo diseño.

---

## 12. Recomendación de siguiente fase

1. Autorizar migración `family_id NULL` + índices.  
2. Implementar escritura de `fid` en register + purge por familia en logout.  
3. Activar filtro de envío (excluir o degradar `NULL`) tras ventana de re-registro.  
4. Opcional: `fcmToken?` en logout (Android posterior) como defensa en profundidad.  
5. No tocar componente R2 de `SEC-7A-09` en esa fase salvo autorización aparte.

---

## 13. Estado

- Diseño C.3.1 **implementado** en C.3.2 y **cerrado** en C.3.3  
- Acta cierre: `docs/FASE6_3_7C3_3_FCM_SESSION_SECURITY_CLOSE.md`  
- **No** merge / push / deploy / migrate deploy
