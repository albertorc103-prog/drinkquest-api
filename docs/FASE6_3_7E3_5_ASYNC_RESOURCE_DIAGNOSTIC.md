# Fase 6.3.7E.3.5 — Diagnóstico de recursos asíncronos y cierre E.3

**Estado:** **CERRADO** (E.3.5a + `RUN_MINIMAL_ASYNC_DIAG=PASS` · `TERMINATION=CONFIRMED`). Suite Jest handles → **E.11**. Siguiente: E.4.1 Redis (`docs/FASE6_3_7E4_1_DISTRIBUTED_REDIS_INTEGRATION_PLAN.md`).  
**Fecha:** 2026-12-08  
**Workspace:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD:** `ce78b797970aedd85980c1366f9e29a11d094631`

---

## 1. Contexto — E.3.2 + E.3.4 (evidencia real)

### 1.1 E.3.2 integración

| Ítem | Valor |
|------|--------|
| Resultado | **11 PASS** · 0 FAIL · 0 SKIPPED |
| Warning | Jest **Force exiting** (`--forceExit` en runner E.3.1) |

### 1.2 E.3.4 auditoría residual

| Ítem | Valor |
|------|--------|
| `RUN_RESIDUAL_AUDIT` | **PASS** |
| Migraciones | **60** aplicadas · **0** fallidas |
| Tablas públicas | **67** |
| Users / leads / assistance `@it.fixture.test` | **0** / **0** / **0** |
| `storage_object_lifecycles_rows` | **0** |
| `device_tokens_total` | **0** |
| PENDING jobs | **6** |
| PENDING `avatars/it-%/avatar.png` | **6** |
| Otros PENDING | **0** |
| Bars inactive sin owner | **4** |
| Shared seed drink / category | **1** / **1** |
| `VERDICT_STRUCTURAL` | **PASS** |
| `VERDICT_CLEANUP_FIXTURES` | **PASS** |
| `VERDICT_JOBS_POLICY` | **PRESERVE** |

### 1.3 Límites de evidencia

- Cleanup de fixtures de **usuario/lead/assistance** evidenciado (conteo 0).
- Jobs outbox **intencionalmente no** limpiados → 6 PENDING = 4 históricos + 2 E.3.2.
- Soft-close BAR (4) y seeds `it-cat` / `it-fixture-drink` son **residuales esperados**, no fallo de cleanup de emails.
- Preservación de “terceros” no re-probada fila a fila en E.3.4 (agregados + política).
- **No** se ha confirmado aún la causa de `--forceExit` (Prisma/TLS sigue siendo **hipótesis**).

---

## 2. Diagnóstico asíncrono — diseño

### 2.1 Hipótesis (no confirmada)

| Candidato | Estado offline |
|-----------|----------------|
| Workers `setInterval` | **Improbable** — `onModuleInit` no corre con `new Service()` |
| Mocks Redis/FCM/sockets | Sin I/O real en suite |
| Prisma engine / TLS tras `$disconnect` | **Hipótesis principal** — requiere reproducción |
| Handles solo bajo Jest | Posible — por eso diagnóstico **mínimo Node** vs **Jest mínimo** vs **suite 11** |

### 2.2 Capas de diagnóstico (de menos a más invasivo)

| Capa | Qué es | Mutación | Cuándo |
|------|--------|----------|--------|
| **A. Node mínimo RO** | `new PrismaClient` → connect → identity → `SELECT 1` → `$disconnect` → exit | Ninguna | Primero (`-ExecuteMinimalDiag`) |
| **B. Jest mínimo** | Spec gated `E35_ASYNC_DIAG_IT=1` + `--detectOpenHandles` **sin** `--forceExit` | Ninguna | Si A termina limpio o para ver handles Jest+Prisma |
| **C. Suite 11 completa** | `account-deletion.integration` + `--detectOpenHandles` | **Sí** (+2 jobs si re-delete) | Solo si A/B no explican y hay autorización |

### 2.3 Tooling

| Artefacto | Rol |
|-----------|-----|
| `tools/fase6-3-7e3-5-minimal-prisma-ro.mjs` | Diagnóstico Node RO (`--offline` / `--live`) |
| `tools/fase6-3-7e3-5-run-async-diag-it.ps1` | Runner PS 5.1 / Node 24 |
| `src/diagnostics/fase6-3-7e3-5-minimal-prisma.diagnostic.spec.ts` | Jest mínimo gated (skip sin env) |

Preservación: **no** tocar PENDING=6 · bars=4 · shared seeds · workers off · sin las 11.

---

## 3. E.3.5a — Corrección supervisor (causa confirmada)

### 3.1 Fallo observado en live

- Hijo Node: `MINIMAL_RO_LIVE=PASS`, `disconnect=PASS`, `NATURAL_EXIT_PENDING=1`.
- Runner: `minimal live FAIL exit=` (ExitCode vacío) en `fase6-3-7e3-5-run-async-diag-it.ps1`.

### 3.2 Causa

`Start-Process -PassThru` + redirección + `WaitForExit(ms)` en **Windows PowerShell 5.1** deja a menudo `Process.ExitCode = $null` aunque `HasExited=True`.

En PowerShell: **`$null -ne 0` → `$true`**, así que el `if ($proc.ExitCode -ne 0)` fallaba en falso sin ser fallo de Node ni timeout ni fuga Prisma/TLS.

### 3.3 Corrección (solo runner)

- Supervisor `Invoke-SupervisedNode`: `System.Diagnostics.Process` + `ReadToEndAsync` (stdout/stderr) + `WaitForExit(ms)` + `WaitForExit()`.
- Outcomes: `EXIT_0` / `EXIT_NONZERO` / `TIMEOUT` / `EXITCODE_UNAVAILABLE` / `START_FAIL`.
- PASS live exige: ExitCode **0** + HasExited + marcador `MINIMAL_RO_LIVE=PASS` + no Kill.
- Self-test: exit0, exit1, hang→TIMEOUT+Kill, stderr+exit0; contraste confirma `Start-Process` ExitCode=`$null`.

**No** se añadió `--forceExit` ni se aceptó PASS solo por el log del hijo.

---

## 4. Validación offline — **PASS**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-5-run-async-diag-it.ps1 -OfflineSimulation
# o solo supervisor:
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-5-run-async-diag-it.ps1 -SupervisorSelfTest
```

| Entorno | Resultado |
|---------|-----------|
| PowerShell | **5.1** |
| Node | **v24.16.0** |
| `OFFLINE_SIMULATION` / `SUPERVISOR_SELFTEST` | **PASS** |
| Contraste `Start-Process` ExitCode | **`$null` confirmado** (causa del falso FAIL) |

Guards previos + self-test (exit0/1/hang/stderr) + preservación 6/4/seeds + limpieza secretos.

---

## 5. Comando manual — diagnóstico real posterior (corregido)

### 5.1 Mínimo Node RO (recomendado primero)

1. External URL IT → portapapeles.  
2. Ejecutar:

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-5-run-async-diag-it.ps1 -ExecuteMinimalDiag
```

Esperado: `MINIMAL_RO_LIVE=PASS` · `supervisor outcome=EXIT_0 exit=0` · `TERMINATION=CONFIRMED` · `RUN_MINIMAL_ASYNC_DIAG=PASS`.

**Interpretación:**

- PASS con terminación confirmada → connect/disconnect **solo** no deja proceso colgado bajo este supervisor.
- `TIMEOUT` → handle posible; **no** afirmar Prisma/TLS sin más evidencia.
- No basar PASS solo en el log del hijo.

### 5.2 Jest mínimo `--detectOpenHandles`

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-5-run-async-diag-it.ps1 -PrepareJestMinimalDetectOpenHandles
```

### 5.3 Suite completa (excepcional)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-5-run-async-diag-it.ps1 -PrepareJestFullSuiteDetectOpenHandles
```

---

## 6. Criterios de cierre E.3

### GO — cerrar E.3 → transferir a E.4–E.10

| Criterio | Estado |
|----------|--------|
| E.3.2 11/11 PASS | **Sí** |
| E.3.4 residual STRUCTURAL + CLEANUP fixtures PASS | **Sí** |
| Jobs PRESERVE (6 PENDING fixture pattern) | **Sí** |
| Offline E.3.5 PASS | **Sí** (este prompt) |
| Causa `--forceExit` / handles Jest suite | Transferido a **E.11** (diag mínimo Node ≠ resolución de toda la suite Jest) |

### NO-GO cierre E.3

- Fixtures `@it.fixture.test` reaparecen sin explicación  
- Jobs mutados/procesados sin autorización  
- Reintroducir `--forceExit` como “arreglo” sin evidencia  
- Reducir cobertura de las 11  

### Pendientes → E.4–E.10

| Ítem | Destino |
|------|---------|
| Confirmar/cerrar causa `--forceExit` (A→B→C) | **E.4** (ops/diag) |
| FCM `family_id` en IT delete | E.4–E.5 |
| Lifecycle R2 real / backfill | E.6–E.7 |
| `DEFERRED` + worker aislado | E.7–E.8 |
| Asserts audits / `senderId` null | E.4 puntual |
| Política retención 6 PENDING + 4 bars soft | E.4 ops (no borrar en silencio) |

---

## 7. Si el mínimo no reproduce el problema

1. Documentar `RUN_MINIMAL_ASYNC_DIAG=PASS` + exit natural.  
2. Ejecutar **Jest mínimo** + `--detectOpenHandles` (capa B).  
3. Solo entonces valorar suite 11 con handles (capa C) — o instrumentar disconnect en harness **sin** ampliar asserts productivos.  
4. No asumir Prisma/TLS confirmado hasta evidencia de handles impresos o timeout reproducible.

---

## 8. Restricciones respetadas

Sin conexión en E.3.5a (corrección offline) · sin las 11 · sin mutar datos/jobs · sin backfill/migrate · sin backend · solo runner tooling · sin secretos · sin commit/push/deploy.

**Archivo modificado E.3.5a:** `tools/fase6-3-7e3-5-run-async-diag-it.ps1` (+ acta).
