# FASE 6.3.7E.9.5 — Readiness final, publicación controlada y preparación execute

**Fecha:** 2026-12-16  
**Rama:** `integration/cloud-it`  
**Estado:** READINESS OFFLINE + COMMIT SELECTIVO PREPARADO — **sin deploy Cursor; sin execute; webhook E9 disabled**

## 0. Recepción (cinco apartados)

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto y configuración confirmada | Recibido |
| 2 | Objetivo | Recibido |
| 3 | Validaciones finales | Recibido y aplicado |
| 4 | Publicación y ejecución agrupada | Recibido (commit/push selectivo; deploy manual PowerShell) |
| 5 | Restricciones | Recibido y respetado |

---

## 1. Pins exactos fijados en runner

| Identificador | Valor |
|---------------|-------|
| Stripe Account ID | `acct_1Tpypj3bZf7cqrTs` |
| Account fingerprint | `d2cc505bf840` |
| Webhook Endpoint ID | `we_1UnKJO3bZf7cqrTsyCD5SQdC` |
| Eventos obligatorios | **8** (gap Dashboard = vacío) |
| Test Clocks en runner | **No implementado** |

Constantes: `tools/fase6-3-7e9-stripe-prep.mjs`  
Guardas offline: prep / credentials / live-runner / `automate.ps1 -Mode offline`  
Credentials-check live (cuando se autorice): exige coincidencia API de account + webhook id + 8 eventos + disabled.

---

## 2. Validaciones realizadas (esta ventana)

| Check | Resultado |
|-------|-----------|
| Offline prep (pins + 8 eventos + fp) | **PASS** |
| Offline credentials | **PASS** |
| Offline live-runner | **PASS** |
| `automate.ps1 -Mode offline` | **PASS** |
| Nest build (`npm run build`) | **PASS** |
| `npm run migrate:check` | **PASS** (62 migration.sql; sin conectar DB local) |
| Jest 112 | No repetido (E.9.4 aprobado); E.9.5 = pins/runner/docs |

**No** se ejecutó credentials-check API ni mutaciones Stripe desde Cursor.

---

## 3. Pendientes técnicos (revisión honesta)

| Tema | Estado código | Evidencia live |
|------|---------------|----------------|
| Trials tras hard-delete | Hash `googlePlaceId` o `barId`; **limitación** si recrean sin mismo place | Pendiente execute |
| Excepción admin un uso + auditoría | `BarTrialAdminException` + `POST .../trial/exception` | Pendiente |
| Reserva TTL + concurrencia | Reserva 2h; Conflict en paralelo | Unitario OK; live pendiente |
| Pago confirmado → beneficios | Sync + pending_update / invoice.paid | Live |
| Suspensión trial/gracia vencida | `bar-access.rules` reloj app | Live + Test Clock o espera |
| Cancel Stripe antes delete BAR | Port + outbox si `STRIPE_CANCEL_ENABLED` | Live fixtures |
| Dedup webhook recuperable | `stripe_webhook_events` claim/fail | Live |
| Conflictos plan/schedules/cancel | Checkout gates + ConflictException | Live |
| Test Clocks | **No en runner** | Solo si se autoriza permiso |

### Test Clocks — permiso exacto (solo si se autoriza)

| Dashboard | Permiso | Motivo |
|-----------|---------|--------|
| Test clocks (Test helpers) | **Write** (+ Read) | Avanzar 30d trial / renovación / gracia sin espera real |

**Hoy:** no concedido; runner **no** llama Test Clocks. Alternativa: escenarios con avance temporal documentados como “espera real” o evidencia parcial + Checkout interactivo.

### Checkout interactivo (manual)

`T1, T2, T4, T11, T12, T13` — PM / 3DS / abandonar Checkout. No sustituir por mocks.

### Permisos rk — faltantes vs llamadas previstas

| Recurso | Estado |
|---------|--------|
| Accounts/Products/Prices/Webhooks/Events/Invoices/PM Read | Concedidos |
| Customers/Checkout/Subscriptions Write | Concedidos (Schedules vía Subscriptions) |
| Refunds / Products Write / Prices Write / Webhook Endpoints Write | Correctamente **ausentes** |
| Test Clocks Write | **Faltante** solo si se decide usar clocks |

---

## 4. Archivos incluidos en commit selectivo E.9

*(Excluye docs/tools E.4–E.8 y validaciones producción ajenas.)*

### Código / schema
- `prisma/schema.prisma`
- `prisma/migrations/20261216120000_e93_commercial_policies/`
- `prisma/migrations/20261216140000_e94_trial_eligibility/`
- `src/config/subscription.config.ts`
- `src/modules/admin/admin.module.ts`
- `src/modules/admin/admin-subscriptions.controller.ts`
- `src/modules/bars/bars.controller.ts`
- `src/modules/payments/**` (checkout, sync, webhook, dedup, trial eligibility, commercial policy/state, specs)
- `src/modules/subscriptions/bar-access.rules.ts` (+ spec)
- `src/modules/subscriptions/bar-subscription.service.ts`
- `src/modules/subscriptions/enums/bar-access-denial-reason.enum.ts`
- `src/modules/subscriptions/subscription-plan.util.ts`
- `src/modules/subscriptions/subscription-provider-cancellation.port.ts` (+ spec)
- `.env.example`

### Tools / docs E.9
- `tools/fase6-3-7e9-stripe-*.mjs|ps1`
- `docs/FASE6_3_7E9_*.md` (incl. este E.9.5)

### SHA publicado
`f302e4d7d5610c21b0098c93367fe08cfd23d98f` — commit local; push a `origin/integration/cloud-it` (deploy IT-01 manual).

---

## 5. Matriz live definitiva

| Grupo | Casos | Notas |
|-------|-------|-------|
| A | A01–A06 | Identidad, precios, aislamiento, pins |
| T | T01–T15 | Trial 30d |
| C–F | C01–C04, D01–D03, E01–E03, F01–F04 | Upgrade/down/cancel/gracia |
| G–H | G01–G03, H01–H03 | Idempotencia, webhooks |
| I | I01 + CLEAN | Cleanup fixtures |

Execute permanece `e9_live_not_enabled_in_this_window` hasta GO + unlock runner.

---

## 6. Procedimiento agrupado (PowerShell del propietario)

### Variables (no echo / no pegar en chat)

```powershell
# Ya cargadas en sesión:
# DQ_IT_STRIPE_SECRET_KEY=rk_test_…
# DQ_IT_STRIPE_WEBHOOK_SECRET=whsec_…   # secret del endpoint E9

$env:DQ_IT_STRIPE_ACCOUNT_ID_PIN = 'acct_1Tpypj3bZf7cqrTs'
$env:DQ_IT_STRIPE_E9_WEBHOOK_ENDPOINT_ID = 'we_1UnKJO3bZf7cqrTsyCD5SQdC'
# opcional alias:
$env:DRINKQUEST_IT_STRIPE_ACCOUNT_ID_PIN = $env:DQ_IT_STRIPE_ACCOUNT_ID_PIN
```

### 1) Precheck credenciales (0 mutaciones)

```powershell
cd C:\Users\Beto\Documents\vesper\backend
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode offline
$env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK = '1'
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode credentials-check
```

Esperado: `account_pin=PASS`, `e9_webhook_endpoint_id_pin=PASS`, `e9_webhook_events=PASS`, `e9_webhook_disabled=PASS`, `mutations=0`.

### 2) Publicación IT-01 + migraciones (manual Render)

**Precondiciones DB compartida IT-01/IT-02 (comprobar antes de migrate):**

| Check | Acción |
|-------|--------|
| Expiración / plan Render Postgres IT | Confirmar vigencia |
| Respaldo | Snapshot/backup antes de migrate |
| Migraciones E.9 expand-only | Compatibles con IT-02 (mismas tablas; IT-02 código viejo **tolera** columnas nuevas) |
| IT-02 | **No** redeploy sin auth; puede seguir en SHA E.8 hasta autorización |

Env temporal IT-01 (Dashboard Render, no Cursor):

- `BAR_TRIAL_ENABLED=true` (**solo IT-01**)
- `BAR_TRIAL_DAYS=30`
- `STRIPE_SECRET_KEY` / webhook secret test (IT)
- `STRIPE_CANCEL_ENABLED=true` **solo** ventana fixtures (revertir en restore)

Deploy IT-01 al SHA del commit E.9 → health → `prisma migrate deploy` (vía release/render:build).

**Deploys mínimos:** 1 inicial IT-01 + 1 restore env/webhook (IT-02 = 0).

### 3) Activar webhook E9 (Dashboard manual)

Tras health + migrate OK. Confirmar prod Sandbox webhook **disabled**.

### 4) Execute (solo con GO explícito posterior)

```powershell
# NO en esta ventana E.9.5
# $env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED='1'
# $env:DRINKQUEST_IT_STRIPE_E9_EXECUTE='1'
# $env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED='1'
# .\tools\fase6-3-7e9-stripe-automate.ps1 -Mode execute
```

### 5–9) Cleanup → pending → disable E9 → restore env → webhook histórico

Solo si 0 fixtures activos, 0 pending E9, y **sin** riesgo de replay a prod.

```powershell
$env:DRINKQUEST_IT_STRIPE_E9_RESTORE='1'
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode restore-resume
```

---

## 7. Compatibilidad migraciones IT-02

| Migración | Tipo | Efecto en IT-02 (código viejo) |
|-----------|------|--------------------------------|
| `20261216120000_e93_*` | Expand-only | Columnas/tablas nuevas ignoradas por Prisma client viejo |
| `20261216140000_e94_*` | Expand-only | Idem |

**Riesgo:** bajo si no se fuerza generate/deploy IT-02.  
**Requisito:** backup antes de migrate en DB compartida.

---

## 8. Recuperación ante interrupciones

1. Dedup webhook `failedAt` → reentrega Stripe.  
2. Reserva trial TTL 2h.  
3. Cancel fixtures solo `dq_e9_run_id`.  
4. Disable E9; no replay prod.  
5. Revertir env IT-01 (`BAR_TRIAL_ENABLED`, `STRIPE_CANCEL_ENABLED`).  
6. `restore-resume`.

---

## 9. Bloqueos pendientes (no cerrar E.9)

- Evidencia **live** matrices T+A–I.
- Unlock runner execute (hoy stub).
- Account/webhook revalidados por **API** credentials-check del propietario.
- Test Clocks (opcional, no autorizado).
- DEC-09 IVA.
- Retirar probes E.7/E.8 antes de producción.
- IT-02 deploy (sin auth).

**E.9 no declarada cerrada** hasta evidencia live.

---

## 10. Probes E.7/E.8

Confirmado: retirar antes de integrar a producción.
