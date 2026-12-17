# FASE 6.3.7 E.9.7.1 — Recuperación PropertyNotFoundStrict (respuesta deploy Render)

**Estado:** corrección + `deploy-resume` + regresiones offline.  
**Sin** deploy/Stripe mutate desde Cursor. **Sin** commit/push.

---

## 1. Incidencia

| Campo | Valor |
|-------|--------|
| Momento | Tras `STAGE=it01_env_apply GO=PASS`, al solicitar deploy IT-01 |
| Script | `tools/fase6-3-7e9-7-grouped-deploy.ps1` |
| Línea (histórico) | `$dep1 = if ($created1.deploy) { $created1.deploy } else { $created1 }` |
| Error | `PropertyNotFoundStrict` — propiedad `deploy` ausente |
| StrictMode | `Set-StrictMode -Version Latest` (correcto; **no** desactivar) |

**Contexto confirmado antes del fallo:** GO_PREPARE, credentials, backup, precheck, `DATABASE_URL` v2 en ambas instancias, 12 variables IT-01 aplicadas, webhooks E9/prod disabled, `IT02_STRIPE_SKIP=1`.

**Riesgo:** la API Render pudo haber **aceptado** el POST `/deploys` antes del fallo de parseo. No asumir “no hubo deploy”.

---

## 2. Causa raíz

Con **StrictMode Latest**, leer `$obj.deploy` cuando la propiedad **no existe** lanza `PropertyNotFoundStrict` (no evalúa a `$false`).

La API Render a veces responde:

1. **Encapsulado:** `{ "deploy": { "id": "...", "status": "...", "commit": { "id": "..." } } }`
2. **Directo:** `{ "id": "...", "status": "...", "commit": { ... } }`

El patrón `if ($created.deploy)` solo es seguro **sin** StrictMode. E.7/E.8 usan el mismo patrón pero **sin** `Set-StrictMode -Version Latest`, por eso no fallaron allí.

El mismo defecto afectaba potencialmente: IT-02 create, list/poll deploys (`$row.deploy`, `$cur.deploy`), env-vars (`$row.envVar`), health (`$json.services`), logs (`$obj.logs`).

---

## 3. Corrección

Helpers StrictMode-safe en el orquestador:

- `Test-HasProp` / `Get-OptionalProp`
- `Get-RenderNested` / `Get-RenderDeploy` / `Get-RenderEnvVar`
- `Get-DeployId` / `Get-DeployCommitId` / `Get-DeployStatus`

Espejo + regresiones: `tools/fase6-3-7e9-7-render-response.mjs`  
Fixtures: respuesta directa, encapsulada, incompleta (sin id), propiedad ausente, plan resume IT-01/IT-02.

**Regla:** si el outcome del deploy es **desconocido**, **no** re-solicitar automáticamente (`blocked_ambiguous` / `DEPLOY_OUTCOME_UNKNOWN`).

---

## 4. Modo `deploy-resume`

| Paso | Comportamiento |
|------|----------------|
| 1 | Identidad IT-01/IT-02 + rama |
| 2 | Verificar 12 vars IT-01 **sin reescribir**; secrets presentes sin imprimir |
| 3 | Consultar deploys recientes IT-01 |
| 4a | SHA autorizado **live** → verificar health, no redesplegar |
| 4b | Deploy **en curso** del SHA → esperar |
| 4c | Outcome ambiguo → **BLOCKED** (sin POST) |
| 4d | Sin deploy válido → **un** POST commitId |
| 5 | IT-02: `deploy_only` solo si no hay live reciente del SHA (adopción env); si reciente → skip+verify |
| 6 | Post-verify: health, SHA, workers, `drinkquest_test_v2` |
| 7 | Revoke legacy PG → **NO_GO** |
| 8 | Webhook E9 → permanece disabled (resume usa `-SkipWebhookPause`) |

---

## 5. Comando único (sesión autenticada)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend

# Ya en sesión (no Write-Host):
# $env:RENDER_API_KEY = '<…>'
# $env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_…>'   # recomendado para precheck webhook disabled
# $env:DQ_IT_STRIPE_WEBHOOK_SECRET = '<whsec_…>'

$env:DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED = '1'
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode deploy-resume
```

Equivalente:

```powershell
$env:DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED = '1'
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-7-grouped-deploy.ps1 -Resume -SkipWebhookPause
```

Offline previo:

```powershell
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode deploy-prepare
node .\tools\fase6-3-7e9-7-render-response.mjs
```

---

## 6. GO / NO_GO

| Etapa | |
|-------|--|
| Offline / render-response / prepare | **GO** tras PASS local |
| `deploy-resume` | **GO** con `RENDER_API_KEY` + auth flag |
| Re-`deploy-execute` completo | **NO_GO** (reescribiría env; usar resume) |
| Auto-retry si parseo/outcome desconocido | **NO_GO** |
| Revoke `drinkquest_test` | **NO_GO** sin evidencia sesiones |
| Habilitar webhook E9 / Stripe execute | **NO_GO** hasta post_verify resume PASS + decisión manual |
| Restaurar PG legacy | **NO_GO** permanente |

---

## 7. Restricciones cumplidas

Sin deploy desde Cursor; sin reaplicar configs de forma ciega en resume; sin migrate/backup; sin restore PG comprometido; sin activar webhooks/Stripe execute; StrictMode intacto; sin secretos impresos; sin commit/push.
