# FASE 6.3.7 E.9.7 — Automatización agrupada de despliegue IT (Render API)

**Estado:** implementación + validación **offline** (sin execute/deploy desde Cursor).  
**Rama:** `integration/cloud-it`  
**Alcance:** `backend/` únicamente.  
**Commit/push/merge:** **no** en esta ventana.

---

## 1. Objetivo

Un único comando PowerShell autenticado configura y despliega:

| Servicio | Acción | SHA |
|----------|--------|-----|
| **IT-01** | Env Stripe + trial + workers + `DRINKQUEST_IT_PG_USER_PIN=drinkquest_test_v2`, luego **un** deploy `commitId` | `e294a4d6d3d36ea701177827579c6195ca43e3fa` |
| **IT-02** | Solo `deployMode=deploy_only` (adopta `DATABASE_URL` v2). **Sin** código E.9 ni vars Stripe | `5fd345f7a9ca824104ff528b72a5535d0086dea9` |

Preserva `DATABASE_URL` ya actualizada (Save only) y variables ajenas a E.9.  
No repite respaldos ni migraciones. No toca producción ni `main`.

---

## 2. Identidad fijada (precheck obligatorio)

| Pin | Valor |
|-----|--------|
| IT-01 | `drinkquest-api-integration-test-01` / `srv-dccos7brjlhs739od40g` |
| IT-02 | `drinkquest-api-integration-test-02` / `srv-dcg06dks728c73eou7ug` |
| Rama | `integration/cloud-it` |
| PG user | `drinkquest_test_v2` (legacy `drinkquest_test` = **comprometido; nunca restaurar**) |
| PG db | `drinkquest_integration_test` |
| Stripe account | `acct_1Tpypj3bZf7cqrTs` |
| Webhook E9 | `we_1UnKJO3bZf7cqrTsyCD5SQdC` (permanece **disabled** hasta pausa manual) |
| Prices | Explorer / Intermediate / Legend (ids fijados en tooling) |
| Respaldo E9 | `CLOSED_BACKUP_E9` SHA256 `1fe0ab99…` — revalidar, no regenerar |
| Migraciones | **62** aplicadas — no repetir |

---

## 3. Tooling entregado

| Artefacto | Rol |
|-----------|-----|
| `tools/fase6-3-7e9-7-grouped-deploy.ps1` | Orquestador `-Prepare` / `-Execute` |
| `tools/fase6-3-7e9-7-grouped-deploy-offline.mjs` | Guards offline (SHA, plan env, backup, no secretos) |
| `tools/fase6-3-7e9-stripe-automate.ps1` | Modos nuevos `deploy-prepare` / `deploy-execute` + SHA IT-01 actualizado |
| `tools/fase6-3-7e9-stripe-prep.mjs` | `AUTHORIZED_SHA_IT01` alineado a E.9.7 |

Reutiliza: credentials-check Stripe, revalidate-backup, pg-user-rotation-offline, patrón Render de E.7/E.8 (`deploy_only`, env PUT, poll live).

---

## 4. Resultado validaciones offline

Ejecutar desde `backend/`:

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
node .\tools\fase6-3-7e9-7-grouped-deploy-offline.mjs
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode offline
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode deploy-prepare
```

**Esperado:** `OFFLINE_E9_7_GROUPED_DEPLOY=PASS`, `OFFLINE_E9_STRIPE_AUTOMATE=PASS`, `GO_PREPARE=PASS`.

---

## 5. Comando PowerShell agrupado exacto

### Variables de entorno en la terminal (no imprimir)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend

# Ya autenticado / pegar sin Write-Host:
# $env:RENDER_API_KEY = '<render>'
# $env:DQ_IT_STRIPE_SECRET_KEY = '<rk_test_…>'          # restringida
# $env:DQ_IT_STRIPE_WEBHOOK_SECRET = '<whsec_…>'         # endpoint E9

$env:DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED = '1'
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode deploy-execute
```

Equivalente directo:

```powershell
$env:DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED = '1'
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-7-grouped-deploy.ps1 -Execute
```

Preflight sin mutar Render:

```powershell
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode deploy-prepare
```

### Número mínimo de despliegues (este comando)

| # | Servicio | Modo |
|---|----------|------|
| 1 | IT-01 | `commitId` = SHA autorizado E.9.7 |
| 2 | IT-02 | `deploy_only` mismo SHA live |

**Posterior (fuera de este comando):** +1 deploy IT-01 al restaurar flags Stripe/trial tras pruebas.

---

## 6. Qué hace `deploy-execute` (orden)

1. **Precheck GO:** identidad servicios + rama; `DATABASE_URL` ambas → user `drinkquest_test_v2`; workers IT-02 off; credentials Stripe (account/prices/webhook E9 **disabled**/prod Sandbox disabled).
2. **IT-01 env PUT:** tabla E.9.7 (plain + secretos desde `DQ_IT_*`). No toca `DATABASE_URL`.
3. **IT-01 deploy** SHA `e294a4d…` → live + health (database/redis/auth).
4. **IT-02 deploy_only** → SHA sigue `5fd345f7…` + health.
5. **Post-verify:** env v2, pin PG, workers, logs (evidencia adopción), SHA live.
6. **Pausa interactiva:** Enter tras habilitar webhook E9 **manual** (omitible con `-SkipWebhookPause`).
7. Limpia `DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED`. **No** restaura `drinkquest_test`.

---

## 7. Pasos manuales estrictamente indispensables

1. Tener `RENDER_API_KEY`, `DQ_IT_STRIPE_SECRET_KEY` (`rk_test_`), `DQ_IT_STRIPE_WEBHOOK_SECRET` en la sesión.
2. Confirmar en Dashboard (si el script marca BLOCKED): **sesiones** del user PG legacy antes de revocar `drinkquest_test`.
3. **Habilitar** webhook E9 en Dashboard solo tras health+SHA+PG v2 (pausa del script).
4. Confirmar webhook Sandbox → producción **disabled** (el precheck Stripe ya falla si está enabled).
5. Tras pruebas Stripe: `restore-resume` + quitar flags temporales IT-01 + redeploy restore (no tocar PG v2).
6. Revocar `drinkquest_test` **solo** con evidencia de adopción v2 **y** cero sesiones legacy; si no → **BLOCKED**.

---

## 8. Continuidad hacia pruebas Stripe Sandbox

| Ítem | Decisión |
|------|----------|
| Webhook E9 | Deshabilitado hasta pausa post-deploy |
| Permisos `rk_test_` | No ampliar sin autorización; Test Clocks R/W ya documentado en E.9.6 |
| Runner | `automate -Mode execute` (AUTHORIZED+EXECUTE+MUTATE) + Test Clocks + manifiesto + cleanup |
| Históricos Legend | Preservados (cleanup solo manifiesto / `dq_e9_run_id`) |
| PG externo | Sigue bloqueado; runner no necesita PG desde PowerShell |
| Restore | Solo Stripe/flags temporales; **nunca** credencial PG comprometida |
| Harness/probes | Sin autorización en este comando |

Automatizable **sin** ampliar permisos: listar/validar prices, account, webhooks (read), deploy Render, health, env PUT IT-01.

---

## 9. GO / NO_GO por etapa

| Etapa | GO si… | NO_GO si… |
|-------|---------|-----------|
| Offline / deploy-prepare | Guards + backup E9 + SHA pins PASS | Falta tooling, SHA mal, backup inválido |
| Precheck execute | Identidad+rama+URL v2+Stripe pins+webhook E9 disabled+prod Sandbox disabled | Cualquier drift / live key / webhook prod enabled |
| IT-01 env+deploy | Env aplicadas; commit live = `e294a4d…`; health 200 deps ok | Deploy fail / SHA mismatch / DB not ok |
| IT-02 deploy_only | SHA live permanece `5fd345f7…`; health 200 | SHA drift / health fail |
| Adopción PG v2 | Env user v2 + health DB ok + pin IT-01 | Solo “URL presente” sin health |
| Sesiones legacy / revoke | Evidencia Dashboard: 0 sesiones `drinkquest_test` | Sin acceso PG / sin métricas → **BLOCKED** (no revocar) |
| Webhook enable | Post-verify PASS + Enter manual | Prechecks incompletos |
| Stripe execute | Deploy GO + webhook enabled en pausa | Deploy NO_GO / webhook aún disabled |
| Restore | Flags Stripe limpios; PG sigue `drinkquest_test_v2` | Intento de restaurar user legacy |

---

## 10. Recuperación segura

- Fallo mid-deploy: conservar evidencia Render; no revertir a `drinkquest_test`; reintentar solo el servicio fallido con mismos pins.
- Interrupción en pausa webhook: dejar E9 **disabled**; no execute Stripe.
- `restore-resume`: limpia run Stripe; **prohibido** reescribir `DATABASE_URL` con user comprometido.
- Producción / `main` / Android: intactos por diseño (IDs IT-only + guards).

---

## 11. Restricciones de esta ventana (cumplidas)

- No deploy/revoke/Stripe mutate/migrate/backup desde Cursor.
- No secretos impresos.
- No commit/push/merge sin autorización adicional.
- No abrir PostgreSQL a Internet.
- No activar workers globales.
- No claves Stripe live.
