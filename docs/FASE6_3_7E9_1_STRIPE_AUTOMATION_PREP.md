# FASE 6.3.7E.9.1 — Preparación automatización Stripe Test Mode

**Fecha:** 2026-12-16  
**Rama:** `integration/cloud-it`  
**Estado:** AUTOMATIZACIÓN PREPARADA — **sin operaciones Stripe reales ejecutadas**

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto | Recibido |
| 2 | Objetivo | Recibido |
| 3 | Implementación | Recibido |
| 4 | Matriz y decisiones comerciales | Recibido |
| 5 | Restricciones | Recibido y respetado |

## 1. Contexto operativo

| Ítem | Valor |
|------|--------|
| Sandbox | DrinkQuest sandbox (reutilizado; aislamiento controlado) |
| IT-01 SHA | `9fe85e3d4889c23cf1f062013b7ca7dcc23557b6` |
| IT-02 SHA | `5fd345f7a9ca824104ff528b72a5535d0086dea9` |
| Webhook E9 | `DrinkQuest Integration E9` → IT-01; **deshabilitado** |
| API version webhook | `2026-06-24.dahlia` |
| SDK backend | `stripe@^17.7.0` sin `apiVersion` pin en `StripeService` |

### Prices transcritos (validar por API en `credentials-check`)

| Plan | MXN | Price ID |
|------|-----|----------|
| Explorer | 499 | `price_1TpzXk3bZf7cqrTscPlvWVTe` |
| Mixologist | 1000 | `price_1TpzaG3bZf7cqrTs0KmSStHJ` |
| Legend | 1500 | `price_1Tpzbi3bZf7cqrTswAMvRjjW` |

Históricos (incl. 3 Legend simuladas): **preservar**; cleanup solo con metadata `dq_e9_run_id` de la corrida.

### Gap de eventos webhook

El endpoint E9 **no** incluye `customer.subscription.created` (sí en `STRIPE_SETUP.md`). La sync puede cubrir altas vía `checkout.session.completed` + `customer.subscription.updated`. Documentado como `E9_WEBHOOK_EVENT_GAP`.

### Compatibilidad API version

El webhook entrega payloads en `2026-06-24.dahlia`. El cliente Nest usa el default del SDK. `constructEvent` valida firma; la compatibilidad de campos se confirma en credentials-check + primer evento test bajo GO. Si hay drift, pin explícito o alinear versión — **sin cambio de código en esta prep**.

## 2. Artefactos

| Archivo | Rol |
|---------|-----|
| `tools/fase6-3-7e9-stripe-prep.mjs` | Casos, prices, fixtures, protección históricos, DEC |
| `tools/fase6-3-7e9-stripe-credentials.mjs` | Offline + `--check` (lectura API gated) |
| `tools/fase6-3-7e9-stripe-live-runner.mjs` | Offline + live bloqueado |
| `tools/fase6-3-7e9-stripe-automate.ps1` | `offline` / `credentials-check` / `execute` / `restore-resume` |

## 3. Modos

| Modo | Qué hace | Auth |
|------|----------|------|
| `offline` | Guards locales; sin Stripe/Render | ninguna |
| `credentials-check` | GET account/prices/webhooks; **0 mutaciones** | `DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK=1` + `DQ_IT_STRIPE_SECRET_KEY` |
| `execute` | Matriz live (aún `e9_live_not_enabled_in_this_window`) | AUTHORIZED+EXECUTE+MUTATE |
| `restore-resume` | Procedimiento cierre preparado | `DRINKQUEST_IT_STRIPE_E9_RESTORE=1` |

## 4. Matriz preparada

Ver casos en prep (`E9-01`…`E9-54`, `E9-CLEAN`): contratación OK/rechazo, cambio plan, duplicados, concurrencia/idempotencia, firma, OOO, ownership, cancelación (política), bar cerrado, delete vinculado, recuperación, CLEAN/restore.

## 5. Decisiones comerciales abiertas (no implementar)

| ID | Tema |
|----|------|
| DEC-PRORATION | Prorrateo en cambio de plan |
| DEC-PAYMENT-BEHAVIOR | `payment_behavior` / SCA |
| DEC-DOWNGRADE | Política de downgrade / créditos |
| DEC-CANCEL | Cancelación saliente automática |
| DEC-REFUND | Reembolsos |
| DEC-TAX | Impuestos |

## 6. Cierre / restore (procedimiento)

1. Revisar eventos pendientes del webhook E9 (Dashboard).  
2. **Deshabilitar** webhook E9.  
3. Confirmar que el webhook Sandbox→producción sigue **deshabilitado** (no reenviar E9 a prod).  
4. No reenviar/replay eventos E9 al endpoint de producción.  
5. Limpiar solo fixtures `e9.*` de la corrida; preservar Legend históricas.  
6. Retirar env temporales; health IT-01/IT-02.

## 7. Despliegues previstos

**Mínimo: 0** para offline/credentials-check (solo API Stripe lectura + Dashboard).  
**Típico para execute:** 1 sync de env Stripe test en IT-01 (y opcional IT-02 parity) — **requiere autorización Render**. Webhook E9 se habilita solo durante la ventana execute.

## 8. Claves restringidas (E.9.2)

| Prefijo | Veredicto |
|---------|-----------|
| `rk_test_` | **Permitido** (RESTRICTED_TEST, mínimo privilegio) |
| `sk_test_` | **Permitido** (SECRET_TEST) |
| `rk_live_` / `sk_live_` | Rechazado |
| `pk_test_` / `pk_live_` | Rechazado |
| Otro | Rechazado |

Credentials-check usa solo lecturas: Accounts, Prices, Products (opcional vía `price.product`), Webhook Endpoints. Errores clasificados: `credentials_invalid` / `permission_insufficient` / `resource_absent` (sin pedir full-access).

### Matriz de permisos adicionales para runner live (mínimo)

Permisos **ya concedidos** (credentials-check): Accounts read, Products read, Prices read, Webhook Endpoints read.

| Capacidad live E.9 | Recurso Stripe | Permiso adicional estricto | Notas |
|--------------------|----------------|----------------------------|-------|
| Checkout Session create | Checkout Sessions | **Write** | Alta E9-10 |
| Customer create/update (fixture) | Customers | **Write** | Metadata `dq_e9_*` |
| Subscription retrieve | Subscriptions | **Read** | Sync / ownership |
| Subscription update (plan change) | Subscriptions | **Write** | E9-20 in-place |
| PaymentIntent / Invoice observe | Invoices | **Read** | E9-11/E9-41 (vía eventos o GET) |
| Test clock / confirm helpers | — | **No** | Evitar si no hace falta |
| Cancel subscription histórica | Subscriptions Write+ | **No** | Prohibido; solo fixtures e9 |
| Webhook Endpoints update (enable/disable) | Webhook Endpoints | **Write** (opcional) | Preferible Dashboard manual para enable/disable E9 |
| Charges / Refunds | Refunds | **No** hasta DEC-REFUND | |
| Products/Prices Write | Products/Prices | **No** | Solo lectura; no alterar catálogo |

Evitar: `All` / secret key full-access, Billing Portal Write, Coupons Write, File uploads, si no hay caso E9 que lo exija.

## 9. Comandos (PowerShell autenticado)

### Offline (seguro ahora)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Beto\Documents\vesper\backend\tools\fase6-3-7e9-stripe-automate.ps1 -Mode offline
```

### Cargar credenciales temporales (no imprimir)

```powershell
# Preferido E.9: restricted test ya en sesión
# $env:DQ_IT_STRIPE_SECRET_KEY = 'rk_test_…'   # o sk_test_…
$env:DQ_IT_STRIPE_WEBHOOK_SECRET = 'whsec_…'        # signing secret E9
$env:DRINKQUEST_IT_STRIPE_ACCOUNT_ID_PIN = 'acct_…' # tras primer check, fijar pin
```

### Credentials-check (definitivo; tu sesión autenticada)

```powershell
$env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK = '1'
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Beto\Documents\vesper\backend\tools\fase6-3-7e9-stripe-automate.ps1 -Mode credentials-check
Remove-Item Env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK -ErrorAction SilentlyContinue
```

### Execute (bloqueado hasta GO de runner live + enable webhook)

```powershell
$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
# + secret/prices ya en Render IT o sesión
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Beto\Documents\vesper\backend\tools\fase6-3-7e9-stripe-automate.ps1 -Mode execute
```

### Restore-resume

```powershell
$env:DRINKQUEST_IT_STRIPE_E9_RESTORE = '1'
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Beto\Documents\vesper\backend\tools\fase6-3-7e9-stripe-automate.ps1 -Mode restore-resume
```

## 10. Checklist manual previo a credentials-check / execute

- [ ] Webhook E9 sigue **deshabilitado** hasta execute.  
- [ ] Webhook Sandbox→producción **deshabilitado**.  
- [ ] Sin otros destinos `drinkquest-api*` enabled que afecten prod.  
- [ ] No alterar products/prices/subs históricas.  
- [ ] Workers globales / cancel worker siguen off en IT.

## 11. Restricciones cumplidas

Sin Stripe mutacional desde Cursor. Sin live keys. Sin activar webhook E9. Sin Render/prod/Android/commit. Pendientes Git preservados. E.1–E.8 no repetidos. E.9.2: `rk_test_` admitido; sin consultas reales desde Cursor.
