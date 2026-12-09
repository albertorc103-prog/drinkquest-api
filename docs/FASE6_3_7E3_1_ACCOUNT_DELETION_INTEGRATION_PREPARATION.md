# Fase 6.3.7E.3.1 — Preparación de integración account deletion

**Estado:** **CERRADO** (preparación). Ejecución real E.3.2: 11/11 PASS — ver `docs/FASE6_3_7E3_3_ACCOUNT_DELETION_INTEGRATION_AUDIT.md`.  
**Fecha:** 2026-12-08  
**Workspace:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD:** `ce78b797970aedd85980c1366f9e29a11d094631`

---

## 1. Cierre definitivo E.2 (cadena completa)

| Fase | Resultado |
|------|-----------|
| E.2.1 | Preflight IT RO · `GO_FOR_MIGRATE_PLANNING` · checksums explicados |
| E.2.2 | Respaldo real PASS · dump 246076 B · SHA `e50ba6e0…` · list 536 · WRITE no habilitado |
| E.2.3 | Migrate FCM + lifecycle PASS · `applied=60` · postvalidate PASS · backfill NO |
| E.2.4 | `POST_AUDIT_PASS` · `RUN_POST_AUDIT=PASS` · ver §1.1 |

### 1.1 Evidencia auditoría live E.2.4

| Ítem | Valor |
|------|--------|
| `POST_AUDIT_PASS` / `RUN_POST_AUDIT` | **PASS** |
| Aplicadas / pendientes / fallidas | **60** / **0** / **0** |
| `checksum_checked` / `unexplained` | **60** / **0** |
| Kinds | 36 `MATCH_GIT_BLOB` · 21 `MATCH_CRLF_FROM_GIT` · 3 `MATCH_TRAILING_CRLF` |
| FCM / R2 estructura | Verificada |
| `device_tokens_total` | **0** |
| `storage_object_lifecycles_rows` | **0** (backfill NO) |
| `storage_deletion_jobs` PENDING | **4** (preservar; no procesar) |
| Credenciales | Limpieza confirmada |

Actas: `docs/FASE6_3_7E2_*.md`. **E.2 cerrado.** Siguiente: E.3.x account-deletion IT.

---

## 2. Distinción de capas de prueba

| Capa | Qué es | En esta suite |
|------|--------|---------------|
| **Integración PostgreSQL real** | Prisma → IT pinneada | Sí (identidad, hard-delete, leads, locks) |
| **Proveedores externos simulados** | Redis, R2/MinIO, FCM, Stripe, Brevo, sockets | Mocks / env stubs; workers `onModuleDestroy` |
| **No es** | NestFactory HTTP e2e ni workers de poll | Correcto para E.3.1 |

---

## 3. Matriz de las 11 pruebas

Archivo: `src/modules/users/account-deletion.integration.spec.ts`  
Gate: `ACCOUNT_DELETION_IT=1` · fixtures: `fase6-2-it-fixtures.ts` (`runId` único / `beforeEach`)  
Cleanup: `cleanupItFixtureSet` — **solo** emails `@it.fixture.test` + leads/assistance de la corrida · **no** borra jobs/lifecycle globales.

| # | Prueba | PG real | Destructivo | Mocks clave | Riesgo jobs PENDING=4 |
|---|--------|---------|-------------|-------------|------------------------|
| 1 | identidad pinneada | RO | No | — | Nulo |
| 2 | fixtures de terceros presentes | RO | No | — | Nulo |
| 3 | ADMIN no puede hard-delete | Sí | Intento rechazado | revocation | Nulo |
| 4 | USER hard-delete + outbox storage | Sí | DELETE user + INSERT job | R2/lifecycle/revocation | **+1 job nuevo** (avatar); queries por `formerUserId` propio |
| 5 | BAR sin Stripe | Sí | Soft-close bar / QR / reserva | — | Típicamente 0 jobs (sin avatar BAR) |
| 6 | BAR con Stripe 409 + assistance | Sí | Inserts assistance | Stripe port off | Nulo sobre jobs storage |
| 7 | CommercialLead (honeypot/idem/dedupe/mail) | Sí | Inserts leads | Brevo/mail | Nulo |
| 8 | permiso admin commercial leads | **No PG** | No | PermissionsGuard | Nulo |
| 9 | concurrencia dos deletes USER | Sí | 1 delete gana | revocation | **+1 job** típico |
| 10 | concurrencia + dedupe CommercialLead | Sí | 1 lead | mail | Nulo |
| 11 | rollback clearRevoked | Sí | Abortado (TX) | revocation stub throw | Nulo (user permanece) |

**Cobertura no reducida:** no se modifican assertions para forzar PASS.

### 3.1 Compatibilidad hardening (24 commits / 60 migs)

| Tema | Estado | Acción E.3.1 |
|------|--------|----------------|
| `device_tokens.family_id` | Schema OK; fixtures **no** crean tokens | Gap documentado; no bajar asserts |
| `storage_object_lifecycles` | Tabla vacía; lifecycle **mock** en `buildServices` | IT ≠ R2 real; no backfill aquí |
| `DEFERRED` | Enum presente; suite assert solo `PENDING` | Gap worker/DEFERRED |
| `account_deletion_audits` | Código escribe; suite no lee | Gap |
| Doc vs suite | `senderId` null / 2º delete `NotFound` no assertados | Deuda; no “arreglar” ocultando |

### 3.2 Jobs PENDING=4 — hipótesis offline

Origen probable: `fase6-2-final-validation.ps1` ejecutó jest IT **2 veces** × **2** hard-deletes USER con avatar (tests 4 y 9) = **4** outbox `PENDING`. Worker apagado → no COMPLETED. Cleanup no los borra.

**Política E.3.1:** preservar · no procesar · no limpieza global · fixtures solo tocan `formerUserId` propio.

---

## 4. Aislamiento obligatorio

| Campo | Valor |
|-------|--------|
| Host | `dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com` |
| Database | `drinkquest_integration_test` |
| User | `drinkquest_test` |
| URL sesión | `DRINKQUEST_TEST_DATABASE_URL` (+ mirror `DATABASE_URL` por legado del spec) |
| TLS | `sslmode=require` (o verify-full) |
| Gate suite | `ACCOUNT_DELETION_IT=1` |
| Auth destructiva | `DRINKQUEST_IT_DESTRUCTIVE_TEST_AUTHORIZED=1` (≠ WRITE/BACKUP) |

Env stubs (runner): Redis `127.0.0.1:6399`, MinIO/AWS/FCM/Stripe/Brevo/SMTP deshabilitados-IT, `NODE_ENV=test`.  
Sin Nest completo · sin workers de poll · sin servicios productivos.

---

## 5. Tooling

| Artefacto | Rol |
|-----------|-----|
| `tools/fase6-3-7e3-1-run-account-deletion-it.ps1` | Runner unificado; `-OfflineSimulation` / `-ExecuteTests` |
| `tools/fase6-3-7e3-1-offline-prep.mjs` | Inventario 11 + cleanup scoped + gates |
| `tools/fase6-3-7e3-1-assert-post60.mjs` | Preflight post-60 (`--offline` / `--live`) |
| Guards E.2 + `guard-integration-database.mjs` | Anti-prod |

---

## 6. Validación offline — **PASS**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-1-run-account-deletion-it.ps1 -OfflineSimulation
```

| Entorno | Resultado |
|---------|-----------|
| PowerShell | **5.1** |
| Node | **v24.16.0** |
| `OFFLINE_SIMULATION` | **PASS** |

Casos: inventario 11, cleanup scoped, prod, sin `-ExecuteTests`, sin auth destructiva, guard sin/con `ACCOUNT_DELETION_IT`, WRITE≠tests, HEAD, MANIFEST, post60 sin URL, limpieza secretos. Sin jest real.

---

## 7. Comando único — ejecución real (autorización posterior)

1. Copiar External URL IT al portapapeles.  
2. Ejecutar:

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-1-run-account-deletion-it.ps1 -ExecuteTests
```

Esperado: 11/11 PASS · jobs históricos intactos · solo fixtures de la corrida limpiados · credenciales limpias en `finally`.

---

## 8. GO / NO-GO → E.3.2+

### GO

- Offline E.3.1 PASS  
- Live post-60 `POST60_PASS` antes de jest  
- Identidad IT + TLS + `ACCOUNT_DELETION_IT` + `DESTRUCTIVE_TEST_AUTHORIZED`  
- Autorización explícita del propietario  

### NO-GO

- URL/prod/host incorrectos  
- `applied≠60` / fallidas / unexplained  
- Intento de procesar los 4 PENDING o backfill  
- Limpieza global / workers reales / Nest completo  
- Reducir assertions para forzar PASS  

---

## 9. Restricciones respetadas

Sin conexión en preparación · sin ejecutar las 11 · sin procesar jobs · sin backfill/migrate · sin mutar datos ajenos · sin backend local · sin prod/Render/main/Android/web · sin secretos · sin commit/push/deploy · hardenings E.2 preservados.
