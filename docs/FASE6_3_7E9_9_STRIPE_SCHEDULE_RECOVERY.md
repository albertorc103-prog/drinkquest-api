# FASE 6.3.7 E.9.9 — Fallo Subscription Schedule (e42a2aec) y recuperación

**Estado:** causa raíz confirmada (runner + backend); correcciones offline; **sin** mutate Stripe desde Cursor.  
**Run:** `e42a2aec` — stages 1–4 OK; stage 5 FAILED.  
**PG:** `drinkquest_test_v2` vigente; acceso externo bloqueado; legacy revocado.

---

## 1. Evidencia del run

| Ítem | Valor |
|------|--------|
| Manifiesto | `backups/fase6-3-7e9-runs/e42a2aec/manifest.json` |
| Error | `stripe_request_failed label=sub_cancel_period_end status=400 class=unexpected` |
| Log previo | `downgrade_schedule_update_status=400 (may require manual refine)` |
| Schedule creado | `sub_sched_1UnQ3O3bZf7cqrTs1qLDnUWw` → sub `sub_1UnQ343bZf7cqrTsKASdtGpO` |
| Cleanup / restore | **No** ejecutados (auth cleared; manifiesto preservado) |

### Casos — qué sí / no está aprobado

| Caso | Status en results | Veredicto |
|------|-------------------|-----------|
| G-A | PASS | **APPROVED** |
| E9-T01/T02 | PASS | **APPROVED** (API sub ≠ Checkout) |
| E9-T11 | OBSERVED | STARTED_NOT_APPROVED |
| E9-renewal | OBSERVED | STARTED_NOT_APPROVED |
| E9-D01 | MANUAL | STARTED_NOT_APPROVED (update 400) |
| E9-E01 | ausente | NO iniciado |

---

## 2. Causa raíz (confirmada)

1. **`from_subscription` asoció un Subscription Schedule** a la suscripción (creación HTTP 200; recurso en manifiesto).
2. El **update de phases** respondió **HTTP 400** (payload incorrecto / `iterations` / y además **Explorer→Explorer**, no un downgrade real). El runner **continuó** (`needsManual`) en violación de fail-closed.
3. **`cancel_at_period_end` directo** sobre una sub gestionada por schedule → Stripe **400** típico: *managed by a subscription schedule*.

**Hipótesis residual (diag RO confirmará):** mensaje exacto `type/code/param/request_id` del 400 de phases y del cancel.

### ¿Runner o backend?

| Superficie | Defecto |
|------------|---------|
| **Runner** | Continuar tras 400; mismo price; phases no alineadas al backend; cleanup cancelaba sub antes que schedule |
| **Backend** | `cancelAtPeriodEnd` y cancelación BAR **no liberaban** schedule previo → mismo 400 si un bar cancela tras DEC-03 |

Políticas comerciales **preservadas** (DEC-03 schedule + DEC-04 period-end; sin cancel inmediata ni refunds como “arreglo”).

---

## 3. Correcciones aplicadas (código; sin deploy aún)

- Diagnóstico Stripe sanitizado: `status`, `type`, `code`, `param`, `msg`, `request_id`; clase `subscription_managed_by_schedule`.
- Runner: fail-closed en update; Legend→Explorer; `release` antes de cancel; cleanup schedules→subs.
- Backend: release schedule en cancel voluntaria y en delete BAR.

**¿Nuevo despliegue?**  
- **Sí, IT-01** (SHA nuevo) para certificar HTTP/persistencia/webhooks del fix backend.  
- Runner: solo tooling local (no requiere deploy).  
- IT-02: sin cambio Stripe; SHA `5fd345f7…` se conserva.

---

## 4. Validaciones offline

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
node .\tools\fase6-3-7e9-9-schedule-recovery.mjs offline
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode schedule-diag-prepare
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode schedule-recover-prepare
node .\tools\fase6-3-7e9-stripe-credentials.mjs offline
node .\tools\fase6-3-7e9-stripe-live-runner.mjs offline
```

---

## 5. Comandos PowerShell (sesión autenticada; posterior)

### Diagnóstico RO

```powershell
$env:DRINKQUEST_IT_STRIPE_E9_SCHEDULE_DIAG_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID = 'e42a2aec'
# $env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_…>'  # no echo; sin MUTATE
node .\tools\fase6-3-7e9-9-schedule-recovery.mjs diag
```

### Cleanup seguro del run (solo manifiesto)

```powershell
$env:DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID = 'e42a2aec'
$env:DRINKQUEST_IT_STRIPE_E9_RESTORE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'
$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED = '1'
$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE = '1'
$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode restore-resume
```

Orden: release/cancel schedule → cancel sub → delete customer → delete clock.  
**No** tocar suscripciones Legend históricas.

### Reanudación / retest

1. Commit+deploy IT-01 del fix backend (autorización aparte).  
2. Webhook E9 solo en ventana autorizada.  
3. `stripe-final` / `execute` con runner corregido.  
4. Certificar vía **HTTP IT + DB + webhooks**, no solo API Stripe directa.

---

## 6. GO / NO_GO

| Etapa | |
|-------|--|
| Offline E.9.9 / diag-prepare / recover-prepare | **GO** tras PASS |
| Declinar E9-D01/E01 como PASS | **NO_GO** (solo OBSERVED/MANUAL/ausente) |
| Diag RO live | **GO** con auth diag (sin MUTATE) |
| Cleanup e42a2aec | **GO** con restore-resume+CLEANUP (fixtures) |
| Stripe execute retest | **NO_GO** hasta cleanup + deploy backend IT-01 + webhook ventana |
| E.9 cerrado | **NO_GO** sin evidencia real completa |
| Históricos / prod / PG legacy restore | **NO_GO** |

---

## 7. Regresiones cubiertas (offline)

- Downgrade sin cancelación (fail-closed update)  
- Cancelación sin schedule  
- Cancelación con downgrade pendiente (release)  
- Eliminación BAR con schedule activo  
- Fallo update schedule detiene secuencia  
- Cleanup/restore ordenado ante fallo parcial  
