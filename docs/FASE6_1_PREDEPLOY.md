# Fase 6.1 — Validación y preparación del backend para producción

**Estado:** preparación completa a nivel código/documentación.  
**Despliegue:** **NO autorizado / NO ejecutado.**  
**Veredicto:** el backend **no se declara listo para producción** mientras existan bloqueadores críticos (§20).

---

## 1. Workspace y estado Git

| Componente | Esperado | Verificado |
|------------|----------|------------|
| Workspace | `C:\Users\Beto\Documents\vesper` | OK |
| Backend | `C:\Users\Beto\Documents\vesper\backend` | OK |
| Backend `main` | `f0ef74e` | OK |
| `integration/account-deletion` | `489a462` | OK |
| `feature/commercial-leads` | `9b6d594` | OK |
| Android `integration/android-account-deletion` | `64d8d5a` | OK |
| Android `main` | `340e2ee` | OK |
| Android versionCode / versionName | 12 / 2.0.2 | OK (`app/build.gradle.kts`) |
| Untracked local | `backend/backups/` (dumps) | **no commitado** |

Web oficial (fuera del workspace, solo referencia): `https://drinkquest.app` @ `95e4377` (Render Static Site).

---

## 2. Rama creada y commit base

| Ítem | Valor |
|------|--------|
| Rama | `release/web-integration` |
| Base | `feature/commercial-leads` @ `9b6d594` |
| Push | **no** |
| Integración a `main` | **no** |

---

## 3. Scripts Render (`package.json`)

| Script | Comportamiento exacto |
|--------|----------------------|
| `render:build` | CWD = **raíz del repo API** (Root Directory vacío). Ejecuta `migrate:check` (solo validación de archivos de migración) → `prisma generate` → `nest build` → `build:seed`. **No** aplica migraciones. **No** toca PostgreSQL. |
| `render:start` | `node scripts/render-bootstrap.mjs` → preflight medallas (RO) → **`prisma migrate deploy`** → postcheck → **seed** (salvo `SKIP_DB_SEED=1`) → catalog sync (salvo `SKIP_CATALOG_SYNC=1`) → **`node dist/main.js`**. |

Hallazgos críticos:

- Las migraciones se aplican en **start**, no en build.
- El seed es idempotente en gran medida, pero sigue ejecutándose en cada arranque salvo `SKIP_DB_SEED=1`.
- No hay referencias operativas a `backend/backend` anidado en estos scripts; el anidado **no participa**.
- `backend/backend` **no se elimina** en esta fase.

---

## 4. Health Check

| Campo | Valor |
|-------|--------|
| Ruta exacta (prefijo global) | `/api/v1/health` |
| **Health Check Path (Render)** | `/api/v1/health` |
| Método | `GET` |
| Auth | Ninguna (`@SkipThrottle`) |
| 200 | `{ status: "ok" \| "degraded", services: {...}, mailDetail, timestamp }` |
| 503 | Si `database`/`prisma`/`jwt`/`storage`/`redis`/`env` reportan `error` (p. ej. DB caída) |

Dependencias: PostgreSQL (`SELECT 1`), JWT secrets, MinIO/R2 config, Redis `PING`, mail verify (degraded si falla).

Verificación no destructiva (prod actual `f0ef74e`):

- `GET https://drinkquest-api.onrender.com/api/v1/health` → `status: ok`
- `GET https://api.drinkquest.app/api/v1/health` → `status: ok` (HTTPS operativo en la prueba de esta fase)

---

## 5. Migraciones nuevas (validación estática)

Orden respecto a histórico:

1. … migraciones previas hasta estado prod `f0ef74e`
2. `20261130120000_user_account_hard_delete` — enums storage/audit; `chat_messages.sender_id` nullable + `ON DELETE SET NULL`; tablas `account_deletion_audits`, `storage_deletion_jobs`
3. `20261130140000_bar_account_hard_delete` — enum `SUBSCRIPTION_PENDING`; `subscription_cancellation_jobs`; columnas audit BAR (`IF NOT EXISTS`)
4. `20261130160000_commercial_leads` — enums + tabla `commercial_leads` + índices únicos idempotency/dedupe
5. `20261130210000_bar_deletion_assistance` — **nuevo en 6.1** — solicitudes asistidas BAR

Compatibilidad: migraciones BAR usan `IF NOT EXISTS` / `DO $$` para enums; USER asume FKs previas de `20260924180000`.  
Riesgo de bloqueo: `ALTER COLUMN … DROP NOT NULL` en `chat_messages` (lock corto en tabla grande).  
**No aplicadas a producción en esta fase.**

---

## 6. Estado de las pruebas PostgreSQL

| Tipo | Estado |
|------|--------|
| Unitarias (mocks) | Ejecutadas — ver §15 |
| Integración real PostgreSQL | **No completadas** (sin instancia aislada autorizada) |
| Suite | `account-deletion.integration.spec.ts` permanece gated (`ACCOUNT_DELETION_IT=1`) + guard anti-prod |

**No se consideran completadas** las pruebas PostgreSQL con solo mocks.

---

## 7. Requisitos para base aislada en la nube

| Requisito | Detalle |
|-----------|---------|
| Versión | PostgreSQL **14+** |
| Aislamiento | Distinto de prod (`drinkquest-db`). Fase 6.2 autoriza Postgres temporal Render con DB exacta `drinkquest_integration_test` |
| Datos | Solo ficticios |
| Env | `DRINKQUEST_TEST_DATABASE_URL` → copiar a `DATABASE_URL` solo en sesión IT; `ACCOUNT_DELETION_IT=1`; `NODE_ENV=test` |
| Identidad | `node tools/verify-integration-database-identity.mjs` (solo lectura; no imprime secretos) |
| Migrar | `node tools/guard-integration-database.mjs` luego `npx prisma migrate deploy` |
| Tests | `ACCOUNT_DELETION_IT=1 npx jest --testPathPattern=account-deletion.integration --runInBand` |
| Anti-prod | Guard exige nombre `drinkquest_integration_test`; bloquea `drinkquest-db` / `NODE_ENV=production` |
| Limpieza | Destruir instancia IT temporal; nunca volumen prod |

**No se contrató ni creó** ninguna instancia en esta fase.

---

## 8. Reconciliación de pruebas históricas

Conteo verificable en la base `9b6d594` (antes de los commits de corrección 6.1), alineado con la auditoría de cobertura:

| Dominio | Cifra verificada |
|---------|------------------|
| Regresión eliminación (USER/BAR/concurrency/storage/sub/jwt/revocation/keys) | **61** `it` = **60 PASS + 1 skipped** (IT) |
| Commercial leads | **32 PASS** |
| Conjunto en tip `9b6d594` | **93** `it` (92 unitarios + 1 IT skip) |

| Informe histórico | Cifra | Interpretación |
|-------------------|-------|----------------|
| Validaciones 2.x (B1) | ~**73** | Pre-consolidación; Fase 3.2 documenta **73 → 61** (−12 por mocks B2 / fusión) |
| Tras consolidación 3.2 | **60 PASS + 1 skip** | **Coincide** con Jest del patrón eliminación |
| Fase 4.1 citada como “71” | no verificable como total único | Probable patrón/parcial distinto; total verificable eliminación+leads = **93**, no 71 |

Tras commits 6.1 (`b2787d8`+): se añadieron casos de **bloqueo Stripe 409**, **assistance request**, **CORS** y se ajustaron specs BAR (corrida de cierre: **88 PASS**, 2 skipped en el patrón ampliado de la fase).

**Conservadas:** hard delete USER/BAR (sin Stripe), ADMIN, revocación/JWT denylist, chat SetNull, reservas, QR, storage outbox, subscription outbox/`BLOCKED_AWAITING_POLICY`, commercial spam/idempotencia/admin.  
**Agrupadas/sustituidas:** numeración B1 → specs B2; IT real → checklist + `guard-integration-database`.  
**Nuevas 6.1:** bloqueo Stripe 409, assistance request, CORS web origins.  
**Excluida de CI:** IT PostgreSQL real (skip sin `ACCOUNT_DELETION_IT=1`).  
**Brechas unitarias menores:** sin e2e HTTP admin deletion controller; conservación explícita de mensajes/medallas de terceros sigue en checklist IT.  
**Brecha crítica:** IT real aún no corrida → bloqueador.

> Nota: un análisis de solo lectura sobre `9b6d594` concluyó correctamente que **en esa base** la eliminación BAR con Stripe **no** se abortaba. Eso quedó **corregido** en `b2787d8` (§9).

---

## 9. Solución / bloqueo seguro eliminación BAR

Implementado en `BarAccountDeletionService`:

- Si `bar_subscriptions.stripe_subscription_id` está presente y la cancelación automática **no** está operativa → **`409 Conflict`** `BAR_DELETION_REQUIRES_ASSISTANCE` **antes** de revocar sesiones o borrar.
- Aplica a web, Android y API directa (`POST /users/me/delete`).
- Override ops (documentado, peligroso): `BAR_HARD_DELETE_ALLOW_STRIPE_LINKED=1` tras cancelar en Stripe manualmente.
- Operativa futura: `STRIPE_CANCEL_ENABLED=true` **y** `STRIPE_CANCEL_IMPLEMENTED=true` (esta última aún no existe en código de cancelación real).

Solicitud asistida:

- `POST /api/v1/users/me/bar-deletion-assistance-request`
- Persiste `bar_deletion_assistance_requests`
- Notifica por `MailService.sendOperationalEmail` (best-effort; la solicitud permanece si el mail falla)
- **No** elimina cuenta ni cancela Stripe

---

## 10. Estado de Stripe

| Capacidad | Estado |
|-----------|--------|
| Checkout / webhooks | Operativos en prod (referencia existente) |
| Cancelación saliente | **No implementada**; puerto → `blocked_awaiting_policy` |
| Jobs | Pueden quedar `BLOCKED_AWAITING_POLICY` |
| Reembolsos automáticos | **No** |
| Decisión pendiente | Política fin de periodo vs cancel inmediata; activar implementación bajo autorización |

---

## 11. Compatibilidad Android

Revisión RO @ `64d8d5a` / versionCode 12:

| Tema | Conclusión |
|------|------------|
| API base APK | **No cambiada** en esta fase; sigue apuntando a host histórico |
| `deleted: true` | Conservado |
| `purgeStatus` | Opcional/nullable en parser Android — retrocompatible |
| `senderId` / `userId` nullables | Backend alinea; clientes toleran null en tests DTO |
| 409 BAR assistance | APK consolidada muestra error genérico; **no crashea** si maneja HTTP error (ViewModel ya mapea mensaje). Testers con Stripe activo **no** podrán auto-borrar hasta flujo asistido/UI futura |
| WebSockets / geofences | Sin cambio de contrato en 6.1 |
| Transición | Mantener `drinkquest-api.onrender.com` + `api.drinkquest.app` en paralelo |

---

## 12. Configuración CORS exacta

Variable: `CORS_ORIGINS` — lista separada por **comas**, sin wildcard.

Valor recomendado (preparación; **no aplicado en Render en esta fase**):

```text
https://drinkquest.app,https://www.drinkquest.app
```

Código (`cors.util.ts`) también mergea por defecto esos orígenes + `https://api.drinkquest.app` + origen Render API.

| Aspecto | Valor |
|---------|--------|
| Métodos | GET, HEAD, PUT, PATCH, POST, DELETE, OPTIONS |
| Headers | Authorization, Content-Type, Accept, Idempotency-Key, X-Request-Id |
| Credentials | `true` |
| Sin Origin (Android) | permitido |
| Orígenes no listados | rechazados |

`NEXT_PUBLIC_API_BASE_URL` en Static Site: **aún no habilitar** (restricción de fase).

---

## 13. Variables necesarias para producción (sin secretos)

| Variable | Notas |
|----------|--------|
| `DATABASE_URL` | Existente |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | Existente |
| `CORS_ORIGINS` | Incluir drinkquest.app / www |
| `APP_URL` / `API_BASE_URL` | Valorar `https://api.drinkquest.app` |
| `COMMERCIAL_LEADS_NOTIFY_TO` | default `drinkquestapp@gmail.com` |
| `COMMERCIAL_LEADS_PRIVACY_VERSION` | p.ej. `2026-11-web` |
| `MAIL_ENABLED` + Brevo/SMTP | Ya operativos (health mail ok) |
| `SKIP_DB_SEED` | Valorar `1` en arranques rutinarios post-estabilización |
| `STRIPE_CANCEL_ENABLED` | Mantener **false** hasta autorización |
| `BAR_HARD_DELETE_ALLOW_STRIPE_LINKED` | Solo emergencia ops |
| `STRIPE_CANCEL_IMPLEMENTED` | No activar hasta código real |

---

## 14. Correo comercial

| notifyStatus / caso | Comportamiento |
|---------------------|----------------|
| SENT | Mail OK |
| SKIPPED | Mail disabled/unconfigured; lead **persiste** |
| FAILED | Excepción transporte; lead **persiste** |
| PENDING | Antes del intento |

Destino: `COMMERCIAL_LEADS_NOTIFY_TO` → `drinkquestapp@gmail.com` (referencia).  
**No se enviaron correos reales** en las pruebas de esta fase.

---

## 15. Resultados de pruebas y compilación

| Chequeo | Resultado |
|---------|-----------|
| `prisma validate` | OK |
| `prisma generate` | OK |
| `nest build` | OK (`dist/main.js`) |
| Unitarias deletion + commercial + cors + stripe/storage | **88 passed**, 2 skipped (IT gated) |
| Integración PostgreSQL real | **Pendiente** (bloqueador) |
| Health prod GET | OK (no destructivo) |

---

## 16. Archivos modificados / nuevos (resumen)

- `prisma/schema.prisma` + migración `20261130210000_bar_deletion_assistance`
- `bar-account-deletion.service.ts` (+ specs)
- `users.controller.ts` / `users.service.ts` / `account-deletion.service.ts`
- DTO assistance
- `cors.util.ts` (+ spec)
- `tools/guard-integration-database.mjs`
- `account-deletion.integration.spec.ts`
- `docs/ACCOUNT_DELETION_WEB_CONTRACT.md`
- `docs/FASE6_1_PREDEPLOY.md`

---

## 17. Commits locales (sin push)

| SHA | Mensaje |
|-----|---------|
| `b2787d8` | feat(account-deletion): block BAR hard-delete with Stripe until assisted close |
| `5461ea9` | chore(predeploy): harden CORS for drinkquest.app and IT database guards |
| `d94146c` | docs(fase6.1): add predeploy validation report and BAR assistance contract |

HEAD tip tras este informe: ver commit docs de reconciliación si aplica.

---

## 18. Procedimiento de despliegue controlado (futuro)

1. Confirmar SHA prod actual `f0ef74e` y Auto-Deploy **off**.
2. Backup verificable PostgreSQL.
3. Completar IT PostgreSQL aislada (§7).
4. Validar compat Android / 409 messaging.
5. Preparar env (CORS, notify, APP_URL) **sin** activar web API URL aún.
6. Deploy manual del commit de `release/web-integration` (tras merge autorizado a la rama de deploy).
7. `render:start` aplicará migraciones 120000→140000→160000→210000.
8. Verificar Health Check Path `/api/v1/health`.
9. Validar `https://api.drinkquest.app` y conservar `drinkquest-api.onrender.com`.
10. Pruebas no destructivas + cuentas ficticias **solo con autorización**.
11. Luego: `NEXT_PUBLIC_API_BASE_URL` + rebuild Static Site.
12. Validar formularios comerciales y delete USER.

---

## 19. Estrategia de recuperación

- Rollback de **servicio** Render al deploy `f0ef74e` **no** deshace migraciones ni hard-deletes.
- Restaurar binario ≠ restaurar usuarios/archivos eliminados.
- Recuperación de datos: restore del backup PostgreSQL tomado **antes** del migrate deploy.
- Jobs storage `ABANDONED` / subscription `BLOCKED_*` requieren intervención manual.
- Cambios de env CORS pueden requerir **redeploy/restart**.

---

## 20. Bloqueadores pendientes (críticos)

1. **Pruebas de integración PostgreSQL reales** no ejecutadas (sin DB aislada).
2. **Cancelación Stripe real** no implementada; BAR con Stripe solo vía asistencia.
3. **Backup verificable** pre-migrate aún no ejecutado (requiere propietario).
4. Decisión sobre `SKIP_DB_SEED` en arranques de prod.
5. Política legal de retención (audits/leads) sin plazos vinculantes.
6. UI Android/web para flujo `bar-deletion-assistance-request` (backend listo; clientes no actualizados en esta fase).

---

## 21. Decisiones que debe autorizar el propietario

1. Crear/usar PostgreSQL aislado en la nube para IT.
2. Momento y SHA exacto del deploy backend.
3. Valor final de `CORS_ORIGINS` y cuándo apuntar la web (`NEXT_PUBLIC_API_BASE_URL`).
4. Política Stripe: cancel at period end vs immediate; cuándo implementar cancel saliente.
5. Uso de `BAR_HARD_DELETE_ALLOW_STRIPE_LINKED` solo como excepción documentada.
6. Retención de audits / leads / jobs ABANDONED (revisión legal/comercial).
7. Autorización explícita para aplicar migraciones y para pruebas con cuentas ficticias post-deploy.

---

## 22. Confirmación: producción intacta

- No push.
- No cambio de `main`.
- No deploy Render.
- No migrate deploy contra prod.
- No delete/cancel/charge/refund/email real de pruebas.
- No cambios Namecheap / env Render / web Static Site / Android.
- No modificación de `backend/backend`.
- Health checks solo GET lectura.

**Fase 6.1 detiene aquí a la espera de autorización de despliegue / DB IT.**
