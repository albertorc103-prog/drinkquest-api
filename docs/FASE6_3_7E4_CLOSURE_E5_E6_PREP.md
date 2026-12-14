# FASE 6.3.7E.4 — Cierre técnico y preparación conjunta E.5 / E.6

**Fecha:** 2026-12-09  
**Backend:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `integration/cloud-it`  
**Commit desplegado IT-01:** `8fa981b3d120758528087c9aa75a9aed09b8533e`  
**Runtime:** Node **24.16.0** (Render)  
**Alcance de este prompt:** Documentación + tooling offline. Sin commit/push/deploy, sin HTTP/WS/Redis/PG reales, sin lógica Nest.

---

## 0. Recepción

| # | Apartado | Estado |
|---|----------|--------|
| 1 | Contexto y evidencia real | Documentado |
| 2 | Cierre E.4 + residuales RO | Documentado + tooling offline |
| 3 | Preparación IT-02 | Tabla definitiva |
| 4 | Preparación E.5/E.6 | Tooling + offline PASS |
| 5 | Restricciones | Respetado |

---

## 1. Evidencia real E.4 (no repetir)

| Campo | Valor |
|-------|--------|
| Servicio | Backend IT-01 |
| RUN_ID | `e44-cloud-20261209-02` |
| `RUN_REDIS_R1_R8` | **PASS** |
| R4 | 40 ops · 10 allowed · 30 blocked · hits=11 · errores=0 |
| R8 | PID 80 / 92 · subscribe confirmed · receivers=1 · mensaje capturado |
| cleanup_keys_deleted | **12** |
| harness_claim_preserved | **Sí** |
| Reinicio (PID 62) | R1 PASS → `harness_skip_already_claimed` → `RUN_REDIS_R1_R8=SKIP_CLAIMED` |
| NestJS | Arranque OK |
| Health | HTTP **200** |
| Workers storage / subscription | **Deshabilitados** |

**Decisión:** E.4 componentes Redis cloud = **CERRADO** para IT-01 con este commit. **No** re-ejecutar R1–R8.

### 1.1 Alcance cerrado vs pendiente

| Cerrado | Pendiente |
|---------|-----------|
| R1–R8 en Redis IT privado | HTTP/WS multi-instancia (E.5) |
| Anti-reinicio claim NX + skip | E2E sesión/WS (E.6) |
| Workers outbox off en IT | Topología trust proxy para certificar IP-throttle |
| Health Nest IT-01 | Crear/arrancar IT-02 |
| | Remediación npm audit pre-prod |
| | Auditoría residual **live** RO (solo plan offline aquí) |

---

## 2. Cierre E.4 — residuales (solo lectura)

### 2.1 Semántica crítica

| Concepto | Significado |
|----------|-------------|
| `cleanup_keys_deleted=12` | El harness borró **12 claves que él trackeó** en esa corrida |
| ≠ residuales = 0 | **No prueba** ausencia de claves de runs anteriores (`e44-clou`, `…-01`) ni digests huérfanos |
| `harness_claim_preserved` | Claim `dq:e4it:harness:claimed:<sha256>` **no** se elimina en cleanup |

### 2.2 Plan de auditoría RO (red privada Render)

Tooling: `tools/fase6-3-7e4-residual-readonly-audit.mjs`

```text
node tools/fase6-3-7e4-residual-readonly-audit.mjs --offline   # hecho
node tools/fase6-3-7e4-residual-readonly-audit.mjs --print-plan
# --live: SOLO con DRINKQUEST_IT_RESIDUAL_AUDIT_AUTHORIZED=1 en Shell IT-01 (fase posterior)
```

| Regla | Valor |
|-------|--------|
| Método | `SCAN` + `MATCH` (no `KEYS *`) |
| Red | Privada Render (no assume allowlist Windows) |
| Claims | **PRESERVE** siempre |
| Claves ajenas / prod | **DO_NOT_TOUCH** |
| DEL / FLUSH | **Prohibido** en esta auditoría |

Namespaces de interés (runs conocidos):

- `dq:e4it:e44-clou:*` (legacy truncado)
- `dq:e4it:e44-cloud-20261209-01:*`
- `dq:e4it:e44-cloud-20261209-02:*`
- `dq:thrtl:v1:*` / `dq:wsrl:v1:*` (report-only; filtrar por corrida)
- `online:u:e44-*` / `online_sock:u:e44-*`
- `auth:revoked_sid:e44-*`
- `dq:e4it:harness:claimed:*` → preservar

### 2.3 Limitación Redis Free

Sin persistencia garantizada: un reinicio del Key Value puede borrar claims y residuales. Mitigar retirando flags de harness y usando RUN_ID nuevos solo con autorización.

---

## 3. Configuración definitiva — Backend IT-02

> Crear servicio cuando se autorice (no en este prompt).

### 3.1 Tabla servicio

| Campo | Valor |
|-------|--------|
| **Name** | `drinkquest-api-integration-test-02` |
| **Repository** | `albertorc103-prog/drinkquest-api` |
| **Branch** | `integration/cloud-it` |
| **Commit** | `8fa981b3d120758528087c9aa75a9aed09b8533e` (o tip actual de la rama ≥ este SHA) |
| **Runtime** | Node |
| **NODE_VERSION** | `24.16.0` |
| **Region** | Ohio |
| **Root Directory** | vacío (raíz del repositorio publicado; igual que IT-01). La carpeta anidada `backend/` no contiene `tools/fase6-3-7e4-7-it-render-start.mjs`. |
| **Build Command** | `npm ci && npm run migrate:check && npx prisma generate && npm run build` |
| **Start Command** | `node tools/fase6-3-7e4-7-it-render-start.mjs` |
| **Health Check Path** | `/api/v1/health` |
| **Instance Type** | Free |
| **Auto-Deploy** | **No** |

### 3.2 Variables compartidas con IT-01 (mismos secretos JWT IT)

```text
DRINKQUEST_IT_ENV=1
NODE_ENV=production
HOST=0.0.0.0
NODE_VERSION=24.16.0
TRUST_PROXY_HOPS=0
SKIP_DB_SEED=1
SKIP_CATALOG_SYNC=1
DRINKQUEST_IT_MIGRATE_ON_BOOT=0
MAIL_ENABLED=false
DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER=1
DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER=1
DRINKQUEST_IT_REDIS_MODE=private
DRINKQUEST_IT_REDIS_HOST_PIN=red-dcc7blei0phs738lpip0
DRINKQUEST_IT_REDIS_SERVICE_ID=red-dcc7blei0phs738lpip0
DRINKQUEST_IT_PG_DB_PIN=drinkquest_integration_test
DRINKQUEST_IT_PG_HOST_PIN=<mismo hostname interno dpg-… que IT-01>
DATABASE_URL=<mismo Internal PG IT que IT-01>
REDIS_URL=<mismo Internal Redis IT que IT-01>
JWT_ACCESS_SECRET=<mismo secreto IT que IT-01 — ≥32 — no imprimir>
JWT_REFRESH_SECRET=<mismo secreto IT distinto — ≥32 — no imprimir>
```

### 3.3 Variables exclusivas IT-02

```text
DRINKQUEST_IT_INSTANCE_ID=it-02
APP_URL=https://drinkquest-api-integration-test-02.onrender.com
API_BASE_URL=https://drinkquest-api-integration-test-02.onrender.com/api/v1
CORS_ORIGINS=<orígenes QA + https://drinkquest-api-integration-test-02.onrender.com>
```

### 3.4 Ausentes / deshabilitados (obligatorio)

| Variable | Estado |
|----------|--------|
| `DRINKQUEST_IT_RUN_REDIS_HARNESS` | `0` o ausente (**nunca** 1 en it-02) |
| `DRINKQUEST_IT_REDIS_TEST_AUTHORIZED` | ausente |
| `DRINKQUEST_IT_REDIS_HARNESS_RUN_ID` | ausente |
| `DRINKQUEST_IT_HTTP_E2E_AUTHORIZED` | ausente hasta E.5/E.6 |
| `TRUST_PROXY` | ausente |
| Stripe live / Firebase / Brevo / R2 prod / Places prod | ausentes |
| `SEED_ADMIN_RESET_PASSWORD` / `RENDER_BOOTSTRAP_REPAIR_SAAS` | ausentes |

### 3.5 Criterio GO crear IT-02

- Mismo commit ≥ `8fa981b…`  
- Mismos PG/Redis/JWT IT que IT-01  
- Auto-Deploy off · harness off · workers off · `TRUST_PROXY_HOPS=0`  
- Health 200 tras Manual Deploy  

---

## 4. Preparación conjunta E.5 y E.6

### 4.1 Principio

| Fase | Objetivo | Transporte |
|------|----------|------------|
| **E.5** | HTTP multi-instancia: DTO, auth, CORS, códigos 400/401/403/429/503, throttle distribuido | HTTPS **público** 01↔02 (Free) |
| **E.6** | WS + revocación sesión / force_disconnect cross-instance | HTTPS + WS públicos + Redis IT |

Tooling: `tools/fase6-3-7e5-e6-http-ws-prep.mjs`

```text
node tools/fase6-3-7e5-e6-http-ws-prep.mjs --offline      # ejecutado
node tools/fase6-3-7e5-e6-http-ws-prep.mjs --print-matrix
# --live bloqueado hasta DRINKQUEST_IT_HTTP_E2E_AUTHORIZED=1
```

### 4.2 Matriz (resumen)

**E.5:** E5-H1 health · E5-H2 DTO 400 · E5-H3 401 · E5-H4 401/403 · E5-H5 CORS · E5-H6 429 cross-instance (**no certificar IP si hops=0**) · E5-H7 503 opcional.

**E.6:** E6-W1/W2 WS connect · E6-W3 logout-all force_disconnect 01→02 · E6-W4 change-password revoke · E6-W5 denylist/evict.

### 4.3 Trust proxy (precondición rate-limit por IP)

| `TRUST_PROXY_HOPS` | ¿Certificar throttle por IP cliente? |
|--------------------|--------------------------------------|
| `0` (actual IT) | **NO** — solo peer Render; spoof XFF ignorado |
| `1`/`2` sin `DRINKQUEST_IT_TRUST_PROXY_TOPOLOGY_VALIDATED=1` | **NO** |
| hops validados + flag topología | **SÍ** (procedimiento E.4.11 HTTPS spoof) |

Con hops=0, E5-H6 puede **ejecutarse** como observación Redis/cuenta, pero el resultado **no** certifica rate limiting por IP real.

### 4.4 Autorizaciones

| Env | Uso |
|-----|-----|
| `DRINKQUEST_IT_HTTP_E2E_AUTHORIZED=1` | Obligatoria para `--live` E.5/E.6 |
| `DRINKQUEST_IT_TRUST_PROXY_TOPOLOGY_VALIDATED=1` | Solo tras procedimiento spoof PASS |
| Fixtures | emails `*@it.drinkquest.invalid` · claves `dq:e5it:<runId>:*` |

### 4.5 Comandos (fase autorizada posterior — no ahora)

```bash
# Tras IT-02 healthy + authz:
export DRINKQUEST_IT_HTTP_E2E_AUTHORIZED=1
export DRINKQUEST_IT_E5_BASE_01=https://drinkquest-api-integration-test-01.onrender.com
export DRINKQUEST_IT_E5_BASE_02=https://drinkquest-api-integration-test-02.onrender.com
# node tools/fase6-3-7e5-e6-http-ws-prep.mjs --live   # implementar runner live en microfase E.5
```

### 4.6 Criterios PASS / FAIL

Ver `buildPassFailCriteria()` en el tooling. Resumen:

- **E.5 PASS:** health×2, 400 DTO, 401 sin token, CORS OK; 429-IP solo si topología validada.  
- **E.5 FAIL:** certificar IP-throttle con hops=0; 500 no clasificado.  
- **E.6 PASS:** WS 01+02; revoke en 01 evicta WS en 02; refresh 401.  
- **E.6 FAIL:** evidencia solo single-node; tocar PENDING/prod.

### 4.7 Recuperación

- Retirar `HTTP_E2E_AUTHORIZED` tras corrida.  
- Cleanup solo `dq:e5it:<runId>:*` + usuarios fixture (autorizado).  
- **Preservar** claims E.4.  
- Cold start: backoff health; no re-lanzar R1–R8.  
- No procesar los 6 jobs PENDING de storage.

### 4.8 Deuda npm audit

Vulnerabilidades reportadas en E.4.11 (**pending** remediación dedicada **antes de producción**). No bloquean cierre E.4 IT ni preparación offline E.5/E.6. No aplicar `npm audit fix` aquí.

---

## 5. Resultados offline (este prompt)

```text
node tools/fase6-3-7e4-residual-readonly-audit.mjs --offline  → OFFLINE_RESIDUAL_AUDIT=PASS
node tools/fase6-3-7e5-e6-http-ws-prep.mjs --offline           → OFFLINE_E5_E6_PREP=PASS
```

---

## 6. GO / NO_GO

| Acción | Veredicto |
|--------|-----------|
| Re-ejecutar R1–R8 | **NO_GO** (PASS + anti-reinicio verificado) |
| Cerrar E.4 componentes Redis IT-01 | **GO** (evidencia real) |
| Auditoría residual live RO | **NO_GO** aún (falta authz + Shell privado) |
| Crear IT-02 con tabla §3 | **GO** cuando ops autorice (no este prompt) |
| HTTP/WS live E.5/E.6 | **NO_GO** hasta IT-02 healthy + `HTTP_E2E_AUTHORIZED` |
| Certificar rate-limit por IP | **NO_GO** mientras `TRUST_PROXY_HOPS=0` |
| Remediación npm pre-prod | Pendiente (no olvidar) |

---

## 7. Restricciones respetadas

Sin repetir R1–R8 · sin backend local · sin Redis/PG · sin HTTP/WS reales · sin prod · sin PENDING · sin lógica Nest · sin contratar · sin commit/push/merge/deploy · sin secretos.
