# FASE 6.3.7 E.9.8 — Rotación PG (revoke) + readiness Stripe Sandbox

**Estado:** tooling offline preparado. **Sin** revoke / Stripe execute / firewall desde Cursor.  
**Posture actual:** `deploy-resume` DONE; IT-01 `e294a4d…` / IT-02 `5fd345f7…`; health OK; 12 vars Stripe IT-01; PG URL v2.

---

## 1. Objetivo

1. Evidencia RO de sesiones antes de revocar `drinkquest_test`.
2. Revocación solo vía **API Render** `DELETE .../credentials/drinkquest_test` (no `DROP USER`).
3. Comando agrupado final Stripe Sandbox (posterior).

---

## 2. Verificación PostgreSQL (solo lectura)

### Tooling

| Artefacto | Rol |
|-----------|-----|
| `tools/fase6-3-7e9-8-pg-session-check.mjs` | offline + `check` (identidad, `pg_stat_activity`, `GO_REVOKE`) |
| `tools/fase6-3-7e9-8-pg-revoke.ps1` | prepare / IP `/32` / close / revoke credential |
| Modos automate | `pg-session-prepare`, `pg-session-check`, `pg-revoke-prepare` |

### Pins

| Pin | Valor |
|-----|--------|
| Host | `dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com` |
| DB | `drinkquest_integration_test` |
| Activo | `drinkquest_test_v2` |
| Legacy | `drinkquest_test` (comprometido; nunca restaurar) |
| Postgres ID (default) | `dpg-dc70vra9lscs73br5j0g-a` (`DRINKQUEST_IT_POSTGRES_ID` override) |

### Reglas `GO_REVOKE`

Emite **GO_REVOKE=1** solo si:

1. `current_user` / `current_database` / host coinciden con pins.
2. **Visibilidad suficiente** (`pg_read_all_stats` / superuser / multi-`usename` visible).  
   **Falta de permisos ≠ cero conexiones legacy.**
3. Conexiones `drinkquest_test` (incl. idle) = **0**.
4. Conexiones `drinkquest_test_v2` **excluyendo** el PID diagnóstico ≥ **1**.

Si no: `NO_GO_INSUFFICIENT_VISIBILITY` / `NO_GO_LEGACY_SESSIONS_PRESENT` / etc.

### Preferencia: sin acceso externo

Ideal: consulta desde red privada Render (Shell/job interno) o rol con `pg_read_all_stats` vía Internal URL sin abrir firewall.

Si es **indispensable** External URL:

```powershell
# 1) Abrir SOLO IP pública del operador /32
$env:RENDER_API_KEY = $env:RENDER_API_KEY
$env:DRINKQUEST_IT_PG_FIREWALL_AUTHORIZED = '1'
$env:DRINKQUEST_IT_OPERATOR_CIDR = 'x.x.x.x/32'   # exacto; nunca 0.0.0.0/0
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-8-pg-revoke.ps1 -OpenIp32

# 2) Session check RO (URL External v2 en portapapeles → env; no echo)
$env:DRINKQUEST_IT_PG_SESSION_CHECK_AUTHORIZED = '1'
# $env:DRINKQUEST_TEST_DATABASE_URL = '<external v2>'  # pegar; no Write-Host
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode pg-session-check

# 3) Cierre obligatorio allowlist
$env:DRINKQUEST_IT_PG_FIREWALL_AUTHORIZED = '1'
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-8-pg-revoke.ps1 -CloseIpAllowList
```

### Revocación (solo tras GO_REVOKE=1)

```powershell
$env:DRINKQUEST_IT_PG_GO_REVOKE = '1'
$env:DRINKQUEST_IT_PG_REVOKE_AUTHORIZED = '1'
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-8-pg-revoke.ps1 -RevokeCredential
```

Mecanismo: `DELETE /v1/postgres/{id}/credentials/drinkquest_test`.  
No afecta objetos de la base. No reabrir `0.0.0.0/0`.

---

## 3. Comandos PowerShell exactos (sesión autenticada)

### Offline (ya validable)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode pg-session-prepare
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode pg-revoke-prepare
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode stripe-final-prepare
```

### Session check + revoke (posterior; no desde Cursor)

Ver bloques §2.

### Ejecución final Stripe (posterior; un comando)

Prerrequisitos: revoke confirmado, secretos en sesión, **webhook E9 aún disabled** hasta la pausa.

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend

# $env:RENDER_API_KEY / DQ_IT_STRIPE_SECRET_KEY / DQ_IT_STRIPE_WEBHOOK_SECRET  (no echo)
$env:DRINKQUEST_IT_PG_REVOKE_CONFIRMED = '1'   # tras DELETE credentials exitoso
$env:DRINKQUEST_IT_STRIPE_E9_FINAL_AUTHORIZED = '1'
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-8-stripe-final.ps1 -Execute
```

Secuencia interna del `-Execute`:

1. Confirmar SHA IT-01/IT-02 + health  
2. Credentials-check Stripe Test (`rk_test_`) + webhook E9 disabled / prod Sandbox disabled  
3. Gate `PG_REVOKE_CONFIRMED`  
4. **Pausa** para habilitar solo webhook E9  
5. Runner (`automate -Mode execute`) — Test Clocks, políticas, manifiesto, cleanup, históricos Legend  
6. `restore-resume` (flags temporales; **nunca** PG legacy)  
7. Health + SHA finales  

Equivalente prepare:

```powershell
.\tools\fase6-3-7e9-stripe-automate.ps1 -Mode stripe-final-prepare
```

---

## 4. GO / NO_GO

| Etapa | |
|-------|--|
| Offline session/revoke/stripe-final prepare | **GO** tras PASS |
| `pg-session-check` | **GO** solo lectura; resultado puede ser NO_GO_REVOKE |
| `GO_REVOKE` | **GO** solo con visibilidad + legacy=0 + peers v2 |
| Abrir `/32` | **GO** con auth + CIDR exacto; cierre obligatorio |
| `0.0.0.0/0` | **NO_GO** siempre |
| `RevokeCredential` | **NO_GO** sin `GO_REVOKE=1` |
| Stripe final execute | **NO_GO** hasta revoke confirmado + decisión owner |
| Restaurar `drinkquest_test` | **NO_GO** permanente |
| Redeploy / migrate / backup | **NO_GO** (no repetir) |

---

## 5. Restricciones (ventana E.9.8)

Sin revoke/Stripe/firewall desde Cursor; sin secretos impresos; sin prod/main/Android; sin restore credencial comprometida; StrictMode intacto; sin commit/push.
