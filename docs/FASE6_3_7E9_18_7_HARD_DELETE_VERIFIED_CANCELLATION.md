# E.9.18.7 — Hard-delete BAR con cancelación verificada en solo lectura

Run de referencia: `465bca45` (IT-01 @ `fc37516da6c7721c90cf6df066ffde484fd139d3`).
Sync-smoke comercial PASS (vínculo + EXPLORER→LEGEND); el BAR fixture quedó residual por 409 `BAR_DELETION_REQUIRES_ASSISTANCE`.

## 1. Causa raíz (E.9.18.6)

`assertHardDeleteAllowedForBilling` exigía `cancelStripeBeforeHardDelete() === 'canceled'`, que devolvía `blocked`
si `canExecuteStripeCancellation()` era falso (worker de cancelación + `STRIPE_CANCEL_ENABLED=true` + secret).
IT-01 mantiene el worker deshabilitado por aislamiento (`DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER=1`),
así que un BAR vinculado a Stripe nunca podía borrarse, aunque Stripe ya confirmara la cancelación. Antes de
`fc37516` el sync no vinculaba y el problema no se manifestaba.

Clasificación: bloqueo de seguridad legítimo (DEF-06, fail-closed) + defecto del runner (orden de cleanup y
procedimiento que recomendaba un bypass). No es un defecto de seguridad del backend; sí un acoplamiento
innecesario entre *verificar* una cancelación previa y *ejecutar* una cancelación.

## 2. Cambio de backend

| Pieza | Cambio |
|---|---|
| `SubscriptionProviderCancellationPort.verifySubscriptionAlreadyCanceled()` | Nueva, **solo lectura** (un único `subscriptions.retrieve`). Solo necesita `STRIPE_SECRET_KEY`; no depende de `STRIPE_CANCEL_ENABLED` ni del worker. Nunca cancela, libera ni actualiza nada. |
| `SubscriptionCancellationService.verifyProviderSubscriptionAlreadyCanceled()` | Envuelve la verificación, registra `stripe_hard_delete_cancellation_verification` (outcome/reason, sin secretos) y es fail-closed ante excepciones. |
| `cancelStripeBeforeHardDelete()` | 1) verificación RO; si confirma → `canceled`; 2) si no es concluyente, la **cancelación ejecutable** sigue exigiendo worker + `STRIPE_CANCEL_ENABLED` + secret (DEF-06 intacto). |
| `enqueueForBar(... providerConfirmedCanceled)` | Con confirmación del proveedor el job nace `COMPLETED` (conserva ids Stripe); evita `SUBSCRIPTION_PENDING` eterno cuando el worker está apagado. Sin confirmación sigue `PENDING`. |
| `BarAccountDeletionService` | `assertHardDeleteAllowedForBilling` devuelve `{ providerCanceled }` y lo propaga a `cancelLocalSubscription`. El override legado **no** marca confirmación. |

### Condiciones para confirmar (todas obligatorias)
- `subscription.id` devuelto == `stripeSubscriptionId` vinculado.
- `customer` devuelto (string u objeto) == `stripeCustomerId` vinculado (**obligatorio**; sin customer local → `unverifiable`).
- Si hay `metadata.barId`, debe coincidir con el BAR.
- `status === 'canceled'`.
- Sin `schedule` asociado (cualquier schedule, expandido o no, bloquea).

### Protecciones DEF-06 mantenidas
- Fail-closed: error de red/API, excepción, secret ausente, identidad faltante → bloqueado (409).
- Suscripción activa / trialing / past_due / incomplete / unpaid / paused → bloqueado.
- Schedule pendiente (o cualquier schedule) → bloqueado.
- Discrepancia de subscription/customer/barId → bloqueado.
- **HTTP 404 / `resource_missing` no es confirmación** (`unverifiable/not_found`).
- Sin cambios en `BAR_HARD_DELETE_ALLOW_STRIPE_LINKED`: no se usa ni se recomienda.

## 3. Runner (tools)

1. **Orden de cleanup** (`runOrderedCleanup`, usado por `execute-integral` y `resume-cleanup`):
   Stripe cancelar subs/schedules → hard-delete BAR → Stripe PM/customers/Test Clocks.
   Si el hard-delete queda pendiente, customers/clocks se **conservan** (`stripeRetainedForVerification`) para poder
   reverificar; borrar el Test Clock elimina la suscripción y vuelve inverificable la cancelación (404).
   `cleanupManifestResources(..., { phase: 'all' | 'cancel_subscriptions' | 'remaining' })` (default `all`, comportamiento histórico).
2. **Veredictos separados** en `e9-10-2-integral-results.json` → `verdicts { commercial, cleanup, global }`.
   Cleanup pendiente → `global = COMMERCIAL_PASS_CLEANUP_PENDING` (no es PASS; el wrapper sale con exit≠0 y sin `DONE`),
   sin invalidar `commercial = PASS`. Un hard-fail comercial nunca se degrada a cleanup pendiente.
3. **Sin bypass**: procedimiento del 409 reescrito (verificar en RO → reintentar sin cambiar config → cierre asistido). Test offline
   `runner_never_recommends_hard_delete_override`.
4. **Tiempos persistidos**: `results[].timings` (`linkWaitedMs/linkPolls`) y `detail.timings`
   (`explorerLinkWaitedMs`, `planChangeWaitedMs`, `*Polls`).
5. `cleanup-bar-fixtures` ya no exige que no queden customers/clocks, solo que no queden suscripciones/schedules operativos.

## 4. `trialConsumedAt = null` en el run 465bca45 (sin cambios de lógica)

Conclusión: **cumple la política de trial único**; no es un defecto.

- `trialConsumedAt` solo se fija cuando el sync observa `status = TRIAL` de Stripe (`stripe-subscription-sync.service.ts`, y
  `BarTrialEligibility.markConsumed`). El trial local de registro no consume por diseño (comentario explícito en
  `bar-subscription.service.ts`).
- El fixture `sync-smoke` crea la suscripción **sin** `trial_period_days` (`trialDays: 0`) → nace `active`; nunca hubo trial Stripe que consumir.
- La unicidad del trial se hace cumplir por (a) `BarTrialEligibility` por bar/`googlePlaceId` y (b) el checkout solo concede trial si
  `!localSubscriptionId && !trialConsumedAt`; al vincularse ahora `stripeSubscriptionId`, ese BAR ya no puede obtener un trial nuevo por Checkout.
- Observación cosmética (no modificada): `trialEndsAt` local conserva el valor del trial de registro tras pasar a `ACTIVE`.
- Riesgo residual a decidir comercialmente (fuera de alcance): un BAR que pasa a pago directo sin trial deja `trialConsumedAt = null`;
  hoy queda bloqueado por `localSubscriptionId`, pero si se desvinculara el id podría reabrirse el trial.

## 5. Pruebas (positivas y negativas)
- Puerto (18 casos): confirma solo con canceled + mismo customer + sin schedule (con `STRIPE_CANCEL_ENABLED` off); rechaza active/trialing/past_due/incomplete/unpaid/paused,
  schedule string/objeto, customer distinto o ausente, subscription id distinto, metadata de otro BAR, sin customer local, sin secret, 404, error genérico; nunca llama cancel/update/release.
- Servicio de cancelación (12): verificación independiente del worker, bloqueo ante cada resultado no concluyente, excepción, puerto antiguo, DEF-06 intacto (ejecuta `requestCancel` solo con worker + flag), job `COMPLETED`/`PENDING`.
- Hard-delete end-to-end con servicios reales (E.9.14 DEF-06 + 7 nuevos) y `BarAccountDeletionService` (3 nuevos).
- Fail-before / pass-after: sin los cambios de `src/` las 3 suites de regresión fallan (TS/aserciones).
- Tooling: veredictos, orden de cleanup (feliz, 409 retiene Stripe, sub no cancelada, flag off), fases inválidas, sin bypass, timings, evaluación PS de `COMMERCIAL_PASS_CLEANUP_PENDING`.

## 6. Run 465bca45 — limpieza selectiva
> **Actualización E.9.18.9 (resuelto).** La hipótesis inicial (sub 404 tras borrar el Test Clock) resultó **falsa**: el diagnóstico RO
> (`e9-18-6-diagnose-ro.json`) mostró la suscripción consultable (`canceled`, `schedule: null`, `metadata.barId` = BAR); solo el customer
> figuraba `deleted:true` y el Test Clock 404. Con IT-01 en `98e1306…` la limpieza selectiva terminó en `CLEANUP_DONE`
> (HTTP 201, `purgeStatus=completed`; `activeTotal=0`, `stripeActiveCount=0`, `barFixtureActiveCount=0`, `blocked=0`, `failed=0`),
> sin overrides, sin SQL y sin tocar IT-02/producción. Ver §8.

Texto histórico (hipótesis previa, conservado):
El Test Clock del run fue eliminado a las 15:58:40Z; eliminar un Test Clock borra sus objetos asociados, por lo que la suscripción
`sub_1Up8yq3bZf7cqrTswX6Dj8sd` probablemente responde 404 y **no es verificable**. Con la protección mantenida (404 ≠ confirmación),
el hard-delete seguirá bloqueado: se reporta el bloqueo, no se debilita nada.
`465bca45\e9-18-6-diagnose-ro.ps1` (RO) confirma el estado Stripe; `e9-18-7-cleanup-selective.ps1` solo intenta el borrado si la
verificación RO es positiva (exige autorización, SHA live exacto de IT-01 y runId/BAR exactos); si no, termina en
`BLOCKED_STRIPE_NOT_VERIFIABLE` sin escribir nada. Vía alternativa legítima: cierre asistido (`POST /users/me/bar-deletion-assistance-request` + ADMIN), sin SQL ni overrides.

## 7. Despliegue exclusivo de IT-01 (requiere autorización; no ejecutado)
1. Publicar el commit en `integration/cloud-it` por fast-forward (sin force push) tras confirmar Auto-Deploy desactivado en IT-01/IT-02.
2. `it01-deploy-and-run.ps1 -Mode predeploy-ro` → `deploy-it01-only` con `DRINKQUEST_IT_E9_TARGET_SHA_IT01=<sha>`.
3. Verificar `liveSha(IT-01) == sha`, IT-02 en `5fd345f7a9ca824104ff528b72a5535d0086dea9`, health 200 de IT-01/IT-02/prod, ambos webhooks Stripe disabled.
4. Sin migraciones, sin cambios de env vars, sin habilitar workers.

## 8. Resolución del sync-smoke 465bca45 (E.9.18.9) — evidencia
| Aspecto | Resultado | Fuente |
|---|---|---|
| Veredicto comercial del sync-smoke | **PASS** (ACTIVE EXPLORER → LEGEND vía webhook; HTTP 200 no fue la prueba) | `e9-10-2-integral-results.json` (original, **inalterado**, SHA-256 `16ADFB04E2580E0E103431BD7F6CB43B2C39A65227E5C44A3AD8B8B389EE7E1C`) |
| Veredicto cleanup histórico | `CHECK_RESIDUAL` / `BLOCKED_409_STRIPE_LINKED` con `fc37516…` (registro original preservado) | mismo archivo |
| Veredicto global histórico | `COMMERCIAL_PASS_CLEANUP_PENDING` | mismo archivo |
| Resolución del cleanup | `CLEANUP_DONE` con IT-01 en `98e1306…` (verificación RO de cancelación, sin bypass) | `e9-18-7-cleanup-selective.json` |
| Manifiesto | `bar_fixture.deletedAt=2026-12-21T16:42:41Z`, `cleanupDisposition=hard_deleted`; copia previa en `manifest.pre-e9-18-9.json` | `manifest.json` |
| Identidad verificada antes de borrar | sub `sub_1Up8yq3b…` canceled, customer `cus_Vqqgvss5…` (coincide con manifiesto), sin schedule, `metadata.barId` = BAR | `stripeIdentity` del JSON de cleanup |

Regla de evidencia: el resultado histórico NO se reescribe. La resolución es un registro **adicional**
(`e9-18-9-resolution.json` + `e9-18-9-commercial-evidence-index.json` en el directorio del run).
