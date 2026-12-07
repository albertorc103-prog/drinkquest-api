# FASE 6.3.7B.1 — Seguridad de titularidad Stripe (`SEC-7A-01`)

**Fecha:** 2026-12-07  
**Alcance autorizado:** exclusivamente `SEC-7A-01` (falta de validación de titularidad en `POST /api/v1/bars/subscription/sync`).  
**Baseline:** `main` @ `01f49e0bd0ef35ecd242eb2f29e924e0ce65ba38` (paridad con Render).  
**Rama de trabajo:** `feature/backend-security-hardening` (creada desde `01f49e0`).  
**Auditoría de origen:** `docs/FASE6_3_7A_BACKEND_SECURITY_AUDIT.md`.  
**Estado:** **IMPLEMENTADO, VALIDADO Y REVISADO (6.3.7B.1.1)** — commit local único `fix(security): enforce Stripe subscription ownership` sobre `01f49e0`. Merge, push y deploy **no autorizados**.

---

## 1. Respaldo previo (fuera del repositorio)

| Elemento | Valor |
|---|---|
| Ruta | `%LOCALAPPDATA%\DrinkQuest\backups\fase6-3-7b1-backend-20261207-103052\` |
| `backend-tree\` | Copia del árbol de trabajo (759 archivos, incluye actas y tools no rastreados). Excluye `node_modules`, `dist`, `logs`, `coverage`, `.git`, `.env`, `.env.*` |
| `backend-all-refs.bundle` | `git bundle --all` (todas las ramas). `git bundle verify` → **OK**. SHA-256 `D88546FD75C4B00E2726B81748F367B092300F28E70AA811582A49F404320C6C` |
| `MANIFEST.txt` | Rama/HEAD previos (`main` @ `01f49e0`) y SHA-256 baseline de los archivos tocados |

SHA-256 baseline (antes del cambio):

| Archivo | SHA-256 |
|---|---|
| `src/modules/payments/bar-stripe-checkout.service.ts` | `1CA5ADE1574931C1A1405922DC439EE002AAD59F5A784DAC088FA38F593B64ED` |
| `src/modules/payments/stripe-subscription-sync.service.ts` | `7C6BF4F94F888EAE3E0420293813217798F51B8EECAEE0D3713C72C749950CE3` |
| `src/modules/payments/stripe-webhook.controller.ts` | `3DDAE562911AE24A53BBF0073A07B4AEA3686DF825F4A1DAF68DB5E5577EA8CB` |
| `src/modules/bars/bars.controller.ts` | `45223019B56950B0ACF8A6A6937054934ABF24CD11716B4E6AD352CB7ABF4F89` |

Restauración: `git -C backend checkout main` (el baseline sigue intacto en `main`) o `git clone backend-all-refs.bundle`.

---

## 2. Estado Git

| Repositorio | Rama | HEAD | Cambios |
|---|---|---|---|
| `vesper/backend` | `feature/backend-security-hardening` | `01f49e0` + 1 commit local (6.3.7B.1.1) | Commit con 4 archivos modificados + 8 nuevos en `src/modules/payments` + esta acta. Actas/tools previos (`docs/FASE6_3_3H..5E6`, `tools/fase6-3-5*`, `FASE6_3_7A`) **intactos**, sin rastrear y fuera del commit |
| `vesper` (raíz/Android) | `integration/android-account-deletion` | `eb6bfdd` | **Sin cambios** de código (solo puntero documental en `docs/`) |

`main` no se modificó. `prisma/`, `package.json` y `package-lock.json`: **sin cambios**. Sin `fetch`, `pull`, `commit`, `merge`, `push` ni `deploy`.

---

## 3. Revisión de consumidores (previa al cambio)

| Consumidor | Llamada | Origen de la referencia de bar |
|---|---|---|
| `BarsController.syncSubscription` → `BarStripeCheckoutService.syncSubscriptionFromStripe` | `applyStripeSubscription(sub, bar.id)` | `sessionId` del **cliente** → Checkout Session → Subscription |
| `StripeWebhookController` `checkout.session.completed` | `applyStripeSubscription(sub, session.metadata?.barId)` | Evento firmado por Stripe |
| `StripeWebhookController` `customer.subscription.created/updated/deleted`, `invoice.paid` | `applyStripeSubscription(sub)` | Evento firmado por Stripe |
| `StripeWebhookController` `invoice.payment_failed` | `markPastDue(sub)` | Evento firmado por Stripe |
| Android 2.0.6 `BusinessRepositoryImpl.syncSubscriptionFromStripe` | `POST /bars/subscription/sync { sessionId? }` | Deep link `drinkquest://business/subscription?status=success&session_id=…` |
| Web (`drinkquest.app`) | — | **No consume** este endpoint |

### Defecto confirmado (antes)
1. `syncSubscriptionFromStripe` recuperaba cualquier `sessionId` aportado por el cliente sin comprobar `metadata.barId`, `client_reference_id`, `ownerUserId` ni `customer`.
2. `applyStripeSubscription` resolvía `barId = sub.metadata.barId || fallbackBarId || bar por customer`: con metadata ajena mutaba **otro** bar; sin metadata aplicaba una suscripción ajena al bar del solicitante.
3. `stripeCustomerId: String(stripeSub.customer)` podía persistir `"null"` o `"[object Object]"` (customer ausente/expandido).

---

## 4. Archivos modificados y creados

### Código de producción

| Archivo | Tipo | Cambio |
|---|---|---|
| `src/modules/payments/stripe-ownership.util.ts` | **Nuevo** | Reglas puras de titularidad: `stripeRefId`, `stripeMetadataValue`, `normalizeCheckoutSessionId` (`^cs_[A-Za-z0-9_]{1,250}$`), `resolveConsistentBarId`, `claimedBarIdFromCheckoutSession`, `assertCheckoutSessionOwnership`, `StripeOwnershipError` |
| `src/modules/payments/stripe-subscription-sync.service.ts` | Modificado | Contexto tipado `StripeSyncContext` (`webhook` / `owner_sync`); resolvedor único `resolveOwnedSubscription` (solo lecturas) usado por `applyStripeSubscription` y `markPastDue`; `stripeCustomerId` vía `stripeRefId` |
| `src/modules/payments/bar-stripe-checkout.service.ts` | Modificado | Valida la Checkout Session antes de usarla, coherencia Session↔Subscription, delega con `owner_sync` y `authorizedBarId` de PostgreSQL; logs JSON sin ID de sesión |
| `src/modules/payments/stripe-webhook.controller.ts` | Modificado | `checkout.session.completed` pasa `claimedBarId` (metadata/client_reference_id coherentes); contradicción → descarte sin escribir |
| `src/modules/payments/dto/sync-bar-subscription.dto.ts` | **Nuevo** | `SyncBarSubscriptionDto`: `sessionId?: string \| null`, `@IsOptional @IsString @MaxLength(255)` |
| `src/modules/bars/bars.controller.ts` | Modificado | `@Body() body: SyncBarSubscriptionDto` (antes tipo inline sin validación) |

### Pruebas (excluidas del build por `tsconfig.build.json`)

| Archivo | Pruebas |
|---|---|
| `src/modules/payments/stripe-ownership.mock.ts` | Fixtures/mocks compartidos (Prisma en memoria con spies de escritura; Stripe simulado) |
| `src/modules/payments/stripe-ownership.util.spec.ts` | 12 |
| `src/modules/payments/stripe-subscription-sync.service.spec.ts` | 25 |
| `src/modules/payments/bar-stripe-checkout.service.spec.ts` | 16 |
| `src/modules/payments/stripe-webhook.controller.spec.ts` | 15 |
| `src/modules/payments/dto/sync-bar-subscription.dto.spec.ts` | 7 |

SHA-256 (16 primeros hex) resultantes: `bars.controller.ts` `83848DA2FA46A86B` · `bar-stripe-checkout.service.ts` `2FE71CF15C96F9C4` · `stripe-subscription-sync.service.ts` `3C2A1A01C54074A9` · `stripe-webhook.controller.ts` `C76880C3058B3627` · `stripe-ownership.util.ts` `5661A669F47C0C8F` · `sync-bar-subscription.dto.ts` `C4EAB9F5221D5B91`.

---

## 5. Reglas de titularidad implementadas

### 5.1 Checkout Session aportada por el BAR (`owner_sync`)
El `barId` autorizado se obtiene **siempre** de PostgreSQL (`bar.ownerUserId = JWT.sub`), nunca del cuerpo.

| # | Regla | Rechazo |
|---|---|---|
| S1 | `sessionId` sin forma `cs_…` → se **ignora** (no se consulta Stripe) y se usa la vinculación local | — (log `stripe_sync_session_id_ignored`) |
| S2 | Session ilegible en Stripe → se ignora y se usa la vinculación local | — (log `stripe_sync_session_unreadable`) |
| S3 | `mode` debe ser `subscription` | `checkout_session_mode` |
| S4 | `metadata.barId` y `client_reference_id`, si existen, deben coincidir entre sí y con el bar autorizado | `checkout_session_bar_mismatch` |
| S5 | `metadata.ownerUserId`, si existe, debe ser el usuario autenticado | `checkout_session_owner_mismatch` |
| S6 | Si el bar tiene `stripeCustomerId`, el `customer` de la Session debe coincidir | `checkout_session_customer_mismatch` |
| S7 | Session legacy sin referencias de bar: solo válida si su `customer` es el vinculado localmente | `checkout_session_unverifiable` |
| S8 | El `customer` de la Subscription debe ser el de la Session | `subscription_session_mismatch` |

### 5.2 Subscription (webhooks y `owner_sync`, resolvedor compartido)
Referencias consideradas: `sub.metadata.barId`, barId de contexto (autorizado o declarado por la Session), bar vinculado en PostgreSQL al `customer`, bar vinculado en PostgreSQL al `subscription.id`.

| # | Regla | Rechazo |
|---|---|---|
| R1 | Todas las referencias presentes deben apuntar al **mismo** bar | `subscription_bar_mismatch` |
| R2 | Ninguna referencia → huérfana (comportamiento previo) | log `stripe_subscription_orphan` |
| R3 | El barId de contexto **por sí solo no basta**: se exige metadata de la Subscription o vínculo local (customer o subscription) | `subscription_unverifiable` |
| R4 | La Subscription debe tener `customer` | `subscription_unverifiable` |
| R5 | Si el bar tiene `stripeCustomerId`, el `customer` debe coincidir | `subscription_customer_mismatch` |
| R6 | Suscripción local inexistente: `applyStripeSubscription` → `NotFoundException`; `markPastDue` → omite (ambos como antes) | — |

### 5.3 Efecto del rechazo
- **`owner_sync`:** `403 Forbidden` con mensaje uniforme *«No se pudo verificar la titularidad de la suscripción Stripe para este local.»* (no revela a qué bar pertenece el recurso).
- **Webhook:** se registra `stripe_ownership_rejected` y se responde `200 { received: true }` sin escribir (evita reintentos infinitos de Stripe sobre un evento que nunca será válido).
- **Sin escrituras:** todas las comprobaciones son lecturas (`findFirst`/`findUnique`) y ocurren antes de `BarSubscriptionService.mutate`, único punto de escritura. Las pruebas verifican que `mutate`, `barSubscription.update/updateMany/create/upsert/delete`, `barSubscriptionEvent.create`, `bar.update`, `$transaction` y `$executeRaw` **no** se invocan tras un rechazo.

### 5.4 Flujos legítimos preservados
- Checkout propio (`createCheckoutSession` fija `customer`, `client_reference_id`, `metadata.barId/ownerUserId/plan` y `subscription_data.metadata.barId`) → cumple S3–S8 y R1–R5.
- Cambio de plan: nueva Subscription del mismo customer con metadata propia → permitido (actualiza `stripeSubscriptionId`).
- Sin `sessionId`: sincroniza por `stripeSubscriptionId` local o lista por `stripeCustomerId` local, siempre validado por R1–R5.
- Webhooks legacy sin metadata con customer vinculado → siguen aplicándose al bar vinculado.

---

## 6. Resultados de pruebas (mocks, sin Stripe real, sin red, sin BD)

### 6.1 Focalizadas — `npx jest src/modules/payments`
**5 suites · 75/75 PASS** (69 en 6.3.7B.1 + 6 de errores transitorios añadidas en la revisión 6.3.7B.1.1).

| Escenario requerido | Cobertura |
|---|---|
| Titularidad correcta | util, sync, checkout, webhook-integración |
| Checkout Session ajena | checkout (no consulta la Subscription, no escribe), util |
| Customer ajeno | sync (vinculado a otro bar y no registrado), checkout, util |
| Subscription ajena | sync (con y sin metadata), checkout (Session propia → Sub ajena), webhook-integración |
| Metadata ausente o contradictoria | sync (vacía/ausente, contradictoria), checkout (metadata vs client_reference_id), webhook (no consulta Stripe) |
| Registro legacy válido e inválido | sync (customer o subscription vinculados vs sin vínculo), checkout (Session sin metadata con/sin customer local) |
| Ausencia de escrituras tras rechazo | `expectNoDatabaseWrites` en todos los rechazos |
| Sincronización legítima | checkout (con Session, sin Session, listado por customer, Session ilegible, ID malformado) |
| Regresión de webhooks | 5 tipos de evento, firma inválida/ausente, markPastDue, NotFound previo, integración con servicio real |
| Errores transitorios (no 200) | Fallo de PostgreSQL al resolver/leer, fallo de `mutate`, fallo de API Stripe y fallo en sincronización → se propagan |
| Contrato DTO Android | `{}`, `{sessionId:null}`, `cs_test_…`, placeholder; rechazo de no-string, >255 y propiedades extra |

### 6.2 Suite completa — `npx jest`
| Métrica | Resultado |
|---|---|
| Suites | 74 total: **71 PASS**, 2 FAIL, 1 skipped |
| Tests | 561 total: **537 PASS**, 13 FAIL, 11 skipped (tras la revisión 6.3.7B.1.1) |

Los **13 fallos son preexistentes y ajenos a este cambio** (registrados como `SEC-7A-23`, §11). Se reprodujeron **idénticos (13 failed / 27 passed)** sobre el baseline `01f49e0` en un worktree temporal fuera del repo (eliminado y `git worktree prune` ejecutado). No importan módulos de pagos.

### 6.3 Compilación TypeScript
| Comando | Resultado |
|---|---|
| `npx tsc --noEmit -p tsconfig.json` | **exit 0** |
| `npx tsc --noEmit -p tsconfig.build.json` | **exit 0** |
| `--listFilesOnly` del build | Incluye los 6 archivos de producción; **excluye** `*.spec.ts` y `stripe-ownership.mock.ts` |

ESLint: el repo no tiene `eslint.config.*` compatible con ESLint 9 (registrado como `SEC-7A-24`, §11); no se creó configuración.

---

## 7. Compatibilidad Android 2.0.6/16 y web

| Aspecto | Resultado |
|---|---|
| Ruta y método | Sin cambios (`POST /api/v1/bars/subscription/sync`) |
| Cuerpo | `SyncBarSubscriptionRequest(sessionId: String? = null)` → `{}` o `{ "sessionId": "cs_…" }` aceptados por el DTO |
| Respuesta exitosa | Sin cambios (`BarAccessStateDto` vía `getStateForOwner`) |
| Deep link con placeholder sin sustituir | Ya no consulta Stripe; sincroniza por vinculación local → **201** como antes |
| Rechazo de titularidad (`403`) | `BusinessScreens.refreshAccessInternal` trata cualquier fallo no-401 del sync como no bloqueante y lee `GET /bars/me/access`; **no** revoca sesión (solo 401 revoca, ver 6.3.6E.8) |
| `sessionId` no string o >255 | `400` (antes `500` por `.trim()`); Android nunca lo envía |
| Webhooks Stripe | Firma, tipos de evento y respuesta `200` sin cambios |
| Web `drinkquest.app` | No consume el endpoint; sin impacto |

**No requiere nueva versión de Android ni cambios web.**

---

## 8. Migraciones e infraestructura

- **No requiere migraciones.** Se usan columnas existentes (`stripe_customer_id`, `stripe_subscription_id`, ambas `@unique`).
- Sin cambios en variables de entorno, Render, PostgreSQL, Redis, R2, Brevo ni configuración de Stripe.
- No se modificaron flags de cancelación Stripe (`STRIPE_CANCEL_ENABLED`, `SubscriptionProviderCancellationPort`).

---

## 9. Limitaciones y observaciones

1. **Validación solo con mocks.** No se ejecutó contra Stripe test mode ni contra un despliegue; queda para la fase de verificación aislada (`6.3.7E`) o smoke autorizado post-deploy.
2. **Cambio deliberado de comportamiento en webhooks:** eventos con referencias contradictorias o sin evidencia verificable (sin metadata en la Subscription ni vínculo local) ahora se **descartan con log** en lugar de aplicarse. Los checkouts creados por la API siempre aportan metadata y customer vinculado; activaciones creadas manualmente desde el Dashboard de Stripe sin `metadata.barId` y con un customer no vinculado deberán vincularse primero (admin) o incluir `metadata.barId`.
3. Suscripción anterior activa tras cambio de plan → registrado como `SEC-7A-21` (§11).
4. Webhook sobre BAR dado de baja → registrado como `SEC-7A-22` (§11).
5. Telemetría: los rechazos emiten `stripe_ownership_rejected` con `reason`, `source`, `subscriptionId` y `barId` autorizado, sin datos personales ni IDs de Checkout Session.
6. Fallos preexistentes de `bar-missions` → `SEC-7A-23`; ESLint → `SEC-7A-24` (§11).

---

## 10. Restricciones respetadas

| Restricción | Estado |
|---|---|
| Solo `SEC-7A-01` | **Cumplido** (el DTO del endpoint forma parte de la corrección recomendada de SEC-7A-01; ningún otro hallazgo tocado) |
| Android, web, Render, PostgreSQL, Redis, R2, Brevo sin cambios | **Cumplido** |
| Sin backend local ni conexión a BD real | **Cumplido** (Jest con mocks) |
| Sin operaciones Stripe reales ni cobros | **Cumplido** |
| Flags de cancelación Stripe intactos | **Cumplido** |
| Sin crear/eliminar cuentas | **Cumplido** |
| Sin commit, merge, push ni deploy | **Cumplido** |
| Actas y archivos previos preservados | **Cumplido** |

---

## 11. Pendientes registrados (no corregidos en 6.3.7B.1)

### `SEC-7A-21` — Suscripción anterior activa después de cambio de plan
- **Tipo / severidad:** Error funcional de facturación con impacto de integridad — **Media**. **Estado:** Confirmado por análisis estático.
- **Archivo y función:** `bar-stripe-checkout.service.ts` (`createCheckoutSession`), `stripe-subscription-sync.service.ts` (`applyStripeSubscription`).
- **Evidencia:** cada `checkout.sessions.create({ mode: 'subscription' })` crea una Subscription nueva para el mismo customer; no se cancela ni se reemplaza la anterior. La anterior conserva `metadata.barId` y customer vinculado, por lo que un webhook posterior suyo (p. ej. `customer.subscription.deleted` o `invoice.paid`) supera las reglas de titularidad y sobrescribe el estado/plan del bar.
- **Riesgo:** doble cobro al cliente y estado local que puede retroceder (plan anterior o `CANCELED`) tras un cambio de plan legítimo.
- **Corrección recomendada (futura):** usar actualización de la Subscription existente (cambio de `price`) o portal de facturación, o ignorar eventos de Subscriptions distintas a `stripeSubscriptionId` local cuando esta esté activa; política de cancelación previa autorizada.
- **Pruebas necesarias:** mocks de secuencia S1→S2 con eventos tardíos de S1.
- **Dependencias / infra:** posible ajuste en Android (flujo de cambio de plan) y política Stripe; sin migración prevista.

### `SEC-7A-22` — Webhook puede modificar un BAR dado de baja
- **Tipo / severidad:** Error funcional con impacto de privacidad/integridad — **Media-Baja**. **Estado:** Confirmado por análisis estático.
- **Archivo y función:** `stripe-subscription-sync.service.ts` (`resolveOwnedSubscription`, `applyStripeSubscription`), `bar-account-deletion.service.ts` (cierre: `stripe*Id = null`, `CANCELED`).
- **Evidencia:** tras la baja la fila `bar_subscriptions` se conserva con IDs Stripe anulados; un evento con `metadata.barId` del bar cerrado pasa R1–R5 (sin `stripeCustomerId` local que contradiga) y `mutate` puede reactivar `status`/`qrEnabled`/`promoEnabled` y re-vincular IDs Stripe sobre un local con `deletedAt` y sin titular.
- **Corrección recomendada (futura):** omitir (con log) eventos para bares con `deletedAt` / `isActive=false` o suscripción cerrada por baja, alineado con la política de cancelación Stripe (sin modificar flags en esta fase).
- **Pruebas necesarias:** unit test webhook sobre bar cerrado → sin escrituras.
- **Dependencias / infra:** ninguna en Android/web; sin migración.

### `SEC-7A-23` — 13 fallos preexistentes en `bar-missions`
- **Tipo / severidad:** Cobertura insuficiente / deuda de pruebas (prueba dependiente del reloj) — **Baja**. No es vulnerabilidad. **Estado:** Confirmado y reproducido en baseline.
- **Causa raíz:** los fixtures fijan la temporada en `startsAt 2026-10-01T00:00:00Z` – `endsAt 2026-10-31T23:59:59Z` (`bar-mission-medal-progress.spec.ts:15-16`, `bar-mission-medal-fase5.spec.ts:22-23`), pero `BarMissionMedalProgressService.isWithinSeasonWindow(season, now = new Date())` (`bar-mission-medal-progress.service.ts:241-242`) usa el reloj real. Desde el 2026-11-01 la temporada está vencida, `eligible = eligibleToUnlock && legend.operational && isWithinSeasonWindow(season)` (l. 184) resulta `false` y no se desbloquean medallas. Las pruebas no usan `jest.useFakeTimers()`/`setSystemTime`.
- **Suites y pruebas fallidas (nombres exactos):**

| Suite | Prueba | Aserción |
|---|---|---|
| `src/modules/bar-missions/bar-mission-medal-progress.spec.ts` | `BarMissionMedalProgressService FASE 4 › VISITS › TEST 7: 3/3 completa` | l.184 `eligibleToUnlock` esperado `true`, recibido `false` |
| idem | `BarMissionMedalProgressService FASE 4 › MISSION_COMPLETED › TEST 19: completa = 1` | l.278 idem |
| idem | `BarMissionMedalProgressService FASE 4 › ALL › TEST 23/24: todas completas → eligible 100` | l.316 idem |
| idem | `BarMissionMedalProgressService FASE 4 › ANY › TEST 26/27: una completa → eligible; overall = max` | l.335 idem |
| `src/modules/bar-missions/bar-mission-medal-fase5.spec.ts` | `FASE 5 medal triggers integration › TEST 11-13: QR USED visible; 2 drinks DISTINCT → unlock drinks-only` | l.247 `medals` longitud esperada 1, recibida 0 |
| idem | `FASE 5 medal triggers integration › TEST 17: DRINKS-only sin misión SCAN → evalúa igual` | l.284 idem |
| idem | `FASE 5 medal triggers integration › TEST 18: QR completa drinks + misión en ALL` | l.292 idem |
| idem | `FASE 5 medal triggers integration › TEST 19: una sola evaluación lógica por QR (una notificación)` | l.307 `notificationsDeliver` esperado 1 llamada, recibido 0 |
| idem | `FASE 5 medal triggers integration › TEST 21-24: misión completa → unlock` | l.338 `medals` 1 vs 0 |
| idem | `FASE 5 medal triggers integration › TEST 25: RESERVE_PARTY_OF_TWO → reevaluación` | l.363 idem |
| idem | `FASE 5 medal triggers integration › TEST 28-30: ALL parcial no unlock; completo sí` | l.374 idem |
| idem | `FASE 5 medal triggers integration › TEST 31/32: ANY unlock con una condición` | l.383 idem |
| idem | `FASE 5 medal triggers integration › TEST legacy: 3× MISSION_COMPLETED ALL` | l.440 idem |

- **Evidencia de reproducción sobre baseline:** `git worktree add --detach %TEMP%\dq-6-3-7b1-baseline 01f49e0` + junction a `node_modules`; `npx jest` de ambas suites → **2 suites failed, 13 failed / 27 passed** (idéntico al resultado en la rama). Worktree eliminado y `git worktree prune` ejecutado; `git worktree list` solo muestra el repo principal.
- **Corrección recomendada (futura):** fijar el reloj en las pruebas (`jest.useFakeTimers().setSystemTime(new Date('2026-10-15T12:00:00Z'))`) o inyectar `now`; no cambiar la lógica de producción.
- **Dependencias / infra:** ninguna.

### `SEC-7A-24` — ESLint sin configuración compatible
- **Tipo / severidad:** Deuda técnica de tooling — **Baja**. **Estado:** Confirmado.
- **Evidencia:** `npx eslint src/modules/payments src/modules/bars/bars.controller.ts` → ESLint `9.39.4`: *«couldn't find an eslint.config.(js|mjs|cjs) file»*; el script `npm run lint` usa `--fix` (modificaría archivos) y tampoco tiene configuración plana.
- **Riesgo:** sin análisis estático de estilo/errores comunes en CI/local.
- **Corrección recomendada (futura):** añadir `eslint.config.mjs` (typescript-eslint) y un script `lint:check` sin `--fix`; requiere autorización por tocar dependencias/config.
- **Dependencias / infra:** ninguna en Android/web.

---

## 12. Revisión final 6.3.7B.1.1 (previa al commit local)

| Comprobación | Resultado |
|---|---|
| Validaciones de titularidad antes de escribir | **Confirmado.** `resolveOwnedSubscription` (solo `findFirst`/`findUnique`) precede a `mutate` en `applyStripeSubscription` y `markPastDue`; `assertSessionOwnedBy` y la coherencia Session↔Subscription preceden a `applyStripeSubscription` en la sincronización manual |
| Ausencia de cambios ajenos | **Confirmado.** Diff rastreado limitado a 4 archivos (`bars.controller.ts` solo cambia el tipo del `@Body` de `subscription/sync`); sin cambios en `prisma/`, `package*.json`, Android ni web |
| Webhooks legítimos preservados | **Confirmado.** Firma, tipos de evento, respuesta `200` y resolución por metadata o customer vinculado sin cambios (pruebas de regresión e integración) |
| Protección ante referencias contradictorias | **Confirmado.** R1 y S4 rechazan metadata/contexto/customer/subscription en conflicto, sin escrituras |
| Rechazo definitivo vs. error transitorio en webhooks | **Confirmado.** Solo `StripeOwnershipError` y el caso huérfano (sin referencias) responden `200` con log. Errores de PostgreSQL, de la API Stripe y de `mutate` **se propagan**; `GlobalExceptionFilter` responde `500` (no `HttpException`) y Stripe reintenta. `NotFoundException` por suscripción local inexistente mantiene su `404` previo (también reintentable). Añadidas 6 pruebas que lo verifican |
| Ausencia de secretos | **Confirmado.** Búsqueda de `sk_/rk_/pk_ live|test`, `whsec_` reales, `BREVO`, `password`, `DATABASE_URL`, `REDIS_URL` y claves privadas en archivos del cambio: **sin coincidencias** (solo el literal de prueba `whsec_test`, inferior al patrón y sin valor real) |
| Defectos funcionales nuevos | **Ninguno detectado** → commit local autorizado |

El hash del commit local se registra en el puntero raíz `vesper/docs/FASE6_3_7B1_STRIPE_OWNERSHIP_SECURITY_FIX.md` y en la entrega, para no introducir un SHA autorreferencial en el propio commit.
