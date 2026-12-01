# Fase 6.2 — Integración PostgreSQL real

**Estado: CERRADA** (1 de diciembre de 2026).  
**Evidencia de cierre:** `tools/fase6-2-final-validation.ps1` → `FASE6_2_3_FINAL_VALIDATION: COMPLETED` (log `docs/FASE6_2_IT_RUN_LOG.md`, 2026-12-01 13:35:48Z–13:38:39Z).  
**Commit de preparación validado:** `38e969b` en `release/web-integration`.  
**Despliegue a producción:** no forma parte de esta fase (no ejecutado).

| Ítem | Valor |
|------|--------|
| Workspace | `C:\Users\Beto\Documents\vesper\backend` |
| Rama | `release/web-integration` |
| Host IT | `dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com` |
| Database | `drinkquest_integration_test` |
| User | `drinkquest_test` |
| PostgreSQL | 18.7 |
| Migraciones aplicadas | **58** (54 históricas + 4 nuevas) |
| Tablas esquema público | **66** |

## 1. Cronología de ejecuciones reales

| Etapa | Resultado | Notas |
|-------|-----------|--------|
| Runner inicial (`fase6-2-run`, HEAD `6cfd2b1`) | FAIL en `migrate-new-four` | P3018 / BOM U+FEFF en SQL |
| Recuperación 6.2.1 | FAIL runner | StrictMode: `$Script:FailedMig` no establecido |
| Recuperación 6.2.2 (1ª) | FAIL preflight | Faltaba `DRINKQUEST_TEST_DATABASE_URL` en esa sesión |
| Recuperación 6.2.2 (2ª, `f7c0b98`) | Avance hasta unit | `migrate resolve --rolled-back` OK; 58 migs; seed ×2 OK; IT 8/8 OK; **unit FAIL** (re-ejecutó integración) |
| Validación final 6.2.3 (`38e969b`) | **COMPLETED** | Todas las etapas OK (ver §2) |

Correcciones asociadas: strip BOM + check; parámetro explícito de migración fallida; separación unit/IT; fixtures por `runId`; seed no destructivo; runner post-migración.

## 2. Validación final 6.2.3 (resultado propietario)

Todas las etapas del log (2026-12-01):

1. identity — OK  
2. guard — OK  
3. migrate-status-cli — OK  
4. migrate-status-assert — OK  
5. seed-safety-before — OK  
6. seed-conservation-run — OK  
7. seed-safety-after — OK  
8. jest-integration-1 — OK  
9. jest-integration-2-repeat — OK  
10. jest-unit-related — OK  
11. prisma-validate — OK  
12. prisma-generate — OK  
13. nest-build — OK  
14. build-seed-artifacts — OK  
15. render-artifacts-check — OK  

**Cierre runner:** `FASE6_2_3_FINAL_VALIDATION: COMPLETED`.

## 3. Conteos de pruebas (solo evidencia disponible)

### Integración PostgreSQL

| Evidencia | Cantidad / resultado |
|-----------|----------------------|
| Suite original (recover-resume 6.2.2, confirmada por propietario) | **8 passed / 8 total** (1 suite) |
| Suite ampliada en código @ `38e969b` | **11** casos `it(...)` en `account-deletion.integration.spec.ts` |
| Validación final | `jest-integration-1` OK + `jest-integration-2-repeat` OK (el log **no** imprime el conteo numérico Jest) |

Casos definidos en la suite ampliada (11):

1. Identidad pinneada  
2. Fixtures de terceros  
3. Protección ADMIN  
4. USER hard-delete + terceros/colección/report/QR + re-registro + outbox Storage  
5. BAR sin Stripe (cierre, QR, reserva tercero)  
6. BAR con Stripe 409 + assistance (doble request)  
7. CommercialLead (persistencia, honeypot, idempotencia, dedupe, mail fail, sin BAR)  
8. Permisos admin commercial leads (`PermissionsGuard`)  
9. Concurrencia deletes USER  
10. Concurrencia + dedupe CommercialLead  
11. Rollback / `clearRevoked` ante fallo forzado  

### Unitarias relacionadas

| Evidencia | Cantidad / resultado |
|-----------|----------------------|
| Validación final | `jest-unit-related` **OK** (log sin conteo) |
| Misma herramienta `tools/jest-unit-related.mjs` sobre árbol `38e969b` (corrida de preparación en workspace) | **14 suites passed**, **99 tests passed**, **0** archivos `.integration` |

Suites unitarias seleccionadas (14; exclusión explícita de integración):

- `jwt.strategy.spec.ts`  
- `access-revocation.service.spec.ts`  
- `storage-key.util.spec.ts`  
- `account-deletion.service.spec.ts`  
- `account-deletion.concurrency.spec.ts`  
- `bar-account-deletion.service.spec.ts`  
- `commercial-leads.auth-throttle.spec.ts`  
- `create-commercial-lead.dto.spec.ts`  
- `commercial-leads.service.spec.ts`  
- `commercial-lead.normalize.spec.ts`  
- `storage-deletion.service.spec.ts`  
- `subscription-cancellation.service.spec.ts`  
- `subscription-provider-cancellation.port.spec.ts`  
- `cors.util.spec.ts`  

## 4. Migraciones y conservación histórica

- 54 históricas + 4 nuevas (`user_account_hard_delete`, `bar_account_hard_delete`, `commercial_leads`, `bar_deletion_assistance`) = **58 aplicadas**.  
- Tras recuperación: sin migraciones fallidas pendientes (`migrate status` + `fase6-2-check-migrate-status.mjs`).  
- Fixtures históricos de la corrida IT: **PASS** (`assert-fixtures-intact`).  
- Integridad referencial básica: **PASS**.  
- No se usó `TRUNCATE` generalizado ni `prisma migrate reset` en la validación final.  
- La instancia temporal **no** se eliminó.

## 5. Repetibilidad PostgreSQL

- Fixtures por ejecución: `fase6-2-it-fixtures.ts` (`runId` UUID, `beforeEach` / cleanup acotado).  
- Demostrado en validación final: **dos** ejecuciones consecutivas de la suite de integración (**OK** / **OK**).  
- Causa del fallo unitario previo (`f7c0b98`): el patrón Jest re-incluía `.integration.spec.ts` tras consumir fixtures fijos → `NotFoundException`. Corregido con `jest-unit-related.mjs` (`testPathIgnorePatterns` + flags IT=0 + listTests gate).

## 6. Seed — seguridad

Validado en final con `fase6-2-seed-safety.mjs` (antes/después, sin imprimir hashes):

| Aspecto | Resultado |
|---------|-----------|
| `passwordHash` admin existente | Conservado si `SEED_ADMIN_RESET_PASSWORD` ≠ `true` |
| Rol ADMIN/SUPER_ADMIN | Sin degradación |
| `displayName` | Sin sobrescritura |
| Bebidas | Solo si tabla vacía |
| Misiones/logros/categorías | `upsert` con `update: {}` |
| Duplicados email admin | Rechazados por unique + check |

## 7. Matriz de cobertura vs requisitos originales 6.2

| Requisito | ¿Cubierto con PG real? | Evidencia |
|-----------|------------------------|-----------|
| Identidad / guard IT | Sí | Stages identity/guard |
| Migraciones 54+4 / esquema | Sí | migrate + 66 tablas |
| Conservación fixtures históricos | Sí | assert-fixtures-intact |
| USER hard-delete + libera email + nuevo `userId` | Sí | caso 4 |
| Conserva chat/colección de terceros | Sí | caso 4 |
| Reportes / QR | Sí | caso 4 |
| Anonimización reservas del USER | Sí | caso 4 |
| Outbox Storage en DB | Sí | jobs PENDING (`avatars/…`); **S3 no invocado** |
| BAR sin Stripe cierre comercial | Sí | caso 5 |
| Reserva de tercero en cierre BAR | Sí | caso 5 (CANCELLED, PII tercero) |
| BAR Stripe → 409 + assistance | Sí | caso 6 |
| Idempotencia assistance (mismo `requestId`) | Parcial | dos requests OK; no se exige igualdad de id |
| CommercialLead + honeypot + idempotencia + dedupe | Sí | caso 7 |
| Concurrencia / dedupe CommercialLead | Sí | caso 10 |
| Lead persiste si falla correo | Sí | caso 7; **mail mock** |
| Sin crear BAR automáticamente | Sí | caso 7 |
| Concurrencia deletes USER | Sí | caso 9 |
| Rollback / `clearRevoked` | Sí | caso 11; fallo forzado en `enqueueKeys` |
| Protección endpoints admin leads | Parcial | `PermissionsGuard` en proceso (sin HTTP e2e) |
| Medallas/recompensas de terceros (aisladas) | Parcial | colección sí; medallas/recompensas dedicadas no |
| Cancelación Stripe real | No | política / no implementada; aislada en IT |
| Borrado real MinIO/S3 | No | solo outbox DB |
| Correo real | No | deshabilitado / mock |

## 8. Servicios externos en IT (aislados)

Forzados / simulados en runners: `MAIL_ENABLED=false`, Stripe cancel flags off, Redis/MinIO/SMTP/FCM/AWS/Brevo apuntando a valores no productivos, storage delete mockeado en suite. **No** se cancelaron suscripciones reales, **no** se borraron objetos reales de Storage, **no** se enviaron correos reales.

## 9. Riesgos residuales (fuera del alcance de cierre 6.2)

1. Cancelación Stripe saliente aún no implementada (BAR con Stripe = asistencia).  
2. Outbox Storage no implica borrado físico verificado en proveedor.  
3. Backup verificable de **producción** previo a migrate deploy: pendiente (ops).  
4. Decisión operativa `SKIP_DB_SEED` en arranques de prod.  
5. Cobertura parcial de medallas/recompensas de terceros y e2e HTTP admin.  
6. Rollback de servicio Render **no** revierte migraciones ni hard-deletes.

Ninguno de estos impide cerrar el objetivo de Fase 6.2 (validar migraciones + flujos críticos sobre PostgreSQL real aislado).

## 10. Veredicto

**Fase 6.2 cerrada formalmente.**  
Cobertura suficiente para los requisitos críticos de integración PostgreSQL de eliminación de cuenta, leads comerciales, seed seguro, separación unit/IT y artefactos de build.  
Pendientes listados en §9 se trasladan a preparación/ops de despliegue (Fase 6.3.x), no reabren 6.2.

## 11. Referencias

- Log: `docs/FASE6_2_IT_RUN_LOG.md`  
- BOM/recover: `docs/FASE6_2_1_BOM_RECOVERY.md`  
- Predeploy: `docs/FASE6_1_PREDEPLOY.md`  
- Runner final: `tools/fase6-2-final-validation.ps1`  
- Unit gate: `tools/jest-unit-related.mjs`  
- Fixtures: `src/modules/users/fase6-2-it-fixtures.ts`
