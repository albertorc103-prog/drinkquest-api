# Fase 6.3.7E.3.3 — Auditoría de integración y cobertura residual

**Estado:** **CERRADO** (prep + residual live E.3.4 PASS). Async/`--forceExit` → E.3.5 (`docs/FASE6_3_7E3_5_ASYNC_RESOURCE_DIAGNOSTIC.md`).  
**Fecha:** 2026-12-08  
**Workspace:** `C:\Users\Beto\Documents\vesper\backend`  
**Rama:** `feature/backend-security-hardening`  
**HEAD:** `ce78b797970aedd85980c1366f9e29a11d094631`

---

## 1. Resultados reales E.3.2 (documentados)

| Ítem | Valor |
|------|--------|
| `RUN_ACCOUNT_DELETION_IT` | **PASS** |
| Jest | **11 PASS** · 0 FAIL · 0 SKIPPED |
| Tiempo | **58.58 s** |
| PostgreSQL IT | Real · **60** migraciones · **67** tablas |
| Proveedores externos | Simulados (Redis/R2/FCM/Stripe/Brevo/sockets) |
| Credenciales | Limpieza confirmada |
| Warning | Jest **Force exiting** (`--forceExit` en runner E.3.1) |
| Jobs PENDING antes | **4** (históricos; no procesados) |
| Jobs nuevos E.3.2 | **+2** (un `storage_deletion_job` por cada USER hard-delete exitoso: tests 4 y 9) |

Hipótesis post-E.3.2 (1 corrida): **PENDING ≈ 6** (4+2), todos preservados (cleanup no borra outbox).

Preparación E.3.1: `docs/FASE6_3_7E3_1_ACCOUNT_DELETION_INTEGRATION_PREPARATION.md`.

---

## 2. Diagnóstico offline — `--forceExit`

### 2.1 Qué hace el runner

`tools/fase6-3-7e3-1-run-account-deletion-it.ps1` invoca:

`npx jest … --runInBand --forceExit`

Jest emite *Force exiting* cuando quedan handles abiertos tras la suite.

### 2.2 Hallazgos offline (código)

| Recurso | Hallazgo |
|---------|----------|
| **Workers** `StorageDeletionService` / `SubscriptionCancellationService` | `onModuleInit()` registra `setInterval` + `setTimeout`, pero con `new Service(…)` **Nest no llama** `onModuleInit`. La suite solo llama `onModuleDestroy()` → timers **nunca arrancados**. |
| **Redis / sockets / FCM** | Mocks (`jest.fn`); `REDIS_URL` stub local no conecta en suite. |
| **Lifecycle R2** | Mock no-op en `buildServices`. |
| **`afterEach`** | `cleanupItFixtureSet` (emails `@it.fixture.test`). |
| **`afterAll`** | `prisma.$disconnect()` presente. |
| **Prisma** | Cliente único en `beforeAll` + TLS a Render IT → causa **más probable** de handle residual (engine/pool), no worker activo. |
| **bcrypt** | Hash en fixtures; normalmente no deja timers. |
| **Test 11** | Segundo `buildServices`; mismo patrón destroy sin init. |

### 2.3 ¿`--forceExit` oculta problemas reales?

| Riesgo | Evaluación offline |
|--------|---------------------|
| Worker procesando los 4+2 PENDING | **Bajo** — `onModuleInit` no corre |
| Conexión PG huérfana / engine Prisma | **Medio** — típico con `--forceExit`; verificar con diagnóstico |
| Promesa / timer de dominio vivo | **Bajo** si disconnect completa; no afirmable sin `detectOpenHandles` |

**Conclusión preliminar:** `--forceExit` probablemente enmascara un handle de **Prisma/TLS**, no un worker destructivo. **No** tratarlo como inocuo hasta confirmar.

### 2.4 Comando diagnóstico (posterior; no ejecutado aquí)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-3-run-residual-audit-it.ps1 -PrepareDetectOpenHandles
```

Tras isolation + URL IT (mismo criterio que E.3.1), ejecutar jest **sin** `--forceExit` y **con** `--detectOpenHandles` (texto impreso por el switch). Abortar si cuelga; capturar handles.

---

## 3. Auditoría residual READ ONLY — preparación

### 3.1 Evidencia verificable de “fixture propio”

| Señal | Patrón |
|-------|--------|
| Usuarios / leads / assistance | email / contact `*@it.fixture.test` |
| Jobs de avatar IT | `object_key LIKE 'avatars/it-%/avatar.png'` + `PENDING` |
| Seed compartido (intencional) | `drinks.slug=it-fixture-drink`, `drink_categories.slug=it-cat` |
| **No** es limpieza global | Cleanup **no** toca `storage_deletion_jobs` ni lifecycle |

### 3.2 Qué debe verificar el live (sin borrar)

- `applied=60`, `failed=0`, tablas públicas (~67)
- Conteos `storage_deletion_jobs` por status; patrón `avatars/it-%`
- `storage_object_lifecycles_rows` (esperado 0 sin backfill/mock era)
- `users` / `commercial_leads` / assistance con dominio fixture (esperado 0 si cleanup OK)
- `bars` inactive sin owner (puede incluir soft-close IT; no asumir solo fixtures)
- `device_tokens_total`
- **No** afirmar preservación de terceros sin correlación de IDs de corrida

### 3.3 Tooling

| Archivo | Rol |
|---------|-----|
| `tools/fase6-3-7e3-3-residual-audit-it.mjs` | `--offline` / `--live` |
| `tools/fase6-3-7e3-3-run-residual-audit-it.ps1` | `-OfflineSimulation` / `-ExecuteAudit` / `-PrepareDetectOpenHandles` |

---

## 4. Cobertura adicional (gaps E.3.1 → plan)

| Gap | ¿PG real necesario? | Fase sugerida | Notas |
|-----|---------------------|---------------|-------|
| FCM `family_id` bind/purge en delete | Sí (columna + deleteMany) | **E.4–E.5** o IT dedicada | Suite actual no crea `device_tokens` |
| Lifecycle R2 filas / transiciones | Sí si servicio real | **E.6–E.7** | Hoy mock; no duplicar en las 11 |
| `DEFERRED` + worker batch | Sí + worker controlado | **E.7–E.8** | **No** encender poller contra PENDING históricos sin aislamiento de jobs |
| Outbox transaccional (job en misma TX que delete) | Parcialmente cubierto (assert PENDING) | Ampliar asserts en E.4 | Evitar 2ª suite completa |
| Recursos compartidos (cat/drink seed) | Observacional RO | E.3.3 audit | Persistencia intencional |
| Rollback `clearRevoked` | Cubierto test 11 | Mantener | No duplicar |
| Concurrencia advisory lock | Cubierto tests 9–10 | Mantener; opcional NotFound 2º delete | Deuda doc vs assert |
| `account_deletion_audits` lectura | Sí RO/assert | E.4 | Gap E.3.1 |
| `senderId` null en msgs user borrado | Sí | E.4 assert puntual | No nueva suite |

**Principio:** no duplicar las 11; añadir casos puntuales donde el gap sea de **seguridad/datos** (FCM, lifecycle, audits) en E.4–E.10.

---

## 5. Validación offline E.3.3 — **PASS**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-3-run-residual-audit-it.ps1 -OfflineSimulation -PrepareDetectOpenHandles
```

| Entorno | Resultado |
|---------|-----------|
| PowerShell | **5.1** |
| Node | **v24.16.0** |
| `OFFLINE_SIMULATION` / `DETECT_OPEN_HANDLES_PREP` | **PASS** / **READY** |

Inventario residual, hipótesis PENDING≈6, rechazo prod, gate `-ExecuteAudit`, HEAD, dump bytes, sin WRITE, limpieza secretos. Sin conexión PG · sin jest.

---

## 6. Comando único — auditoría residual live (autorización posterior)

1. External URL IT → portapapeles.  
2. Ejecutar:

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e3-3-run-residual-audit-it.ps1 -ExecuteAudit
```

Esperado orientativo: `VERDICT_STRUCTURAL=PASS` · `users_it_fixture_domain=0` · `lifecycle=0` · `pending` ≥ 4 (hipótesis 6) · `VERDICT_JOBS_POLICY=PRESERVE`.

---

## 7. GO / NO-GO — cierre E.3

### GO cierre E.3 (pasar a E.4+)

- E.3.2: 11/11 PASS documentado  
- Offline E.3.3 PASS  
- Live residual: estructural PASS + fixtures dominio limpiados (o desviaciones explicadas)  
- Jobs: política PRESERVE confirmada (sin procesamiento)  
- `detectOpenHandles` ejecutado en prompt futuro **o** riesgo Prisma aceptado explícitamente por propietario  

### NO-GO

- Fixtures `@it.fixture.test` residuales sin explicación  
- Workers/poller activos o jobs históricos mutados sin autorización  
- Intento de cleanup global / backfill / migrate en esta fase  
- Reducir cobertura de las 11 para silenciar gaps  

---

## 8. Restricciones respetadas

Sin conexión · sin repetir las 11 · sin borrar/procesar jobs · sin workers/backfill/migrate · sin cambiar código productivo · sin backend local · sin prod/Render/main/Android/web · sin secretos · sin commit/push/deploy.
