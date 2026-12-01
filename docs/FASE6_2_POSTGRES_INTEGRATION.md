# Fase 6.2 — Integración PostgreSQL real

**Estado:** preparación 6.2.3 lista para validación final del propietario.  
**Fase NO cerrada** hasta resultados reales de `tools/fase6-2-final-validation.ps1`.

| Ítem | Valor |
|------|--------|
| Rama | `release/web-integration` |
| Host IT | `dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com` |
| Database | `drinkquest_integration_test` |
| User | `drinkquest_test` |
| Migraciones | 58 aplicadas (54 históricas + 4 nuevas) |
| Tablas públicas (post-mig) | 66 |

## Causa de los 2 fallos en jest-unit-related (commit f7c0b98)

El patrón `--testPathPattern='account-deletion|…'` **incluía** `account-deletion.integration.spec.ts`.

1. La etapa IT ya había hard-deleteado los fixtures USER/BAR fijos.
2. La etapa “unit” re-ejecutó la suite de integración **sin recrear** esos usuarios.
3. `deleteOwnAccount` → `NotFoundException: Usuario no encontrado` (líneas ~147 y ~172 del spec previo).

**Corrección:** `tools/jest-unit-related.mjs` lista suites con `--testPathIgnorePatterns=\.integration\.spec\.ts$`, exige 0 hits de integración, fuerza `ACCOUNT_DELETION_IT=0` / `COMMERCIAL_LEADS_IT=0`, y es usado por `fase6-2-run.ps1`, `fase6-2-recover-resume.ps1` y `fase6-2-final-validation.ps1`.

## Repetibilidad de fixtures

- `src/modules/users/fase6-2-it-fixtures.ts` crea un set con `runId` UUID por `beforeEach`.
- Limpieza acotada por emails de la corrida (sin `TRUNCATE` / sin `migrate reset`).
- La validación final ejecuta la suite IT **dos veces seguidas**.

## Seed — revisión de seguridad

| Aspecto | Comportamiento |
|---------|----------------|
| Admin nuevo | Crea con hash de bootstrap |
| Admin existente | **No** toca `passwordHash` salvo `SEED_ADMIN_RESET_PASSWORD=true` |
| Rol ADMIN/SUPER_ADMIN | Conservado (no degradación) |
| displayName | No sobrescrito |
| Bebidas | Solo si tabla vacía |
| Misiones/logros/categorías | `upsert` con `update: {}` (no pisa config existente) |
| Duplicados email | Impedidos por unique + check seed-safety |

Herramienta: `tools/fase6-2-seed-safety.mjs` (snapshot antes/después sin imprimir hashes).

## Matriz de cobertura integración real

| Requisito | Evidencia PG real | Notas |
|-----------|-------------------|--------|
| Identidad pinneada | Sí | `current_database()` |
| Fixtures terceros | Sí | bio + chat |
| Protección ADMIN | Sí | Forbidden |
| USER hard-delete + email libre + nuevo userId | Sí | re-registro en mismo test |
| Conserva mensaje/colección tercero | Sí | chat + `userDrinkUnlock` |
| Reportes / QR integridad | Sí | `targetUserId`/`scannedById` null |
| Anonimización reservas propias USER | Sí | guestName + userId null |
| Storage outbox real | Sí | job PENDING con key `avatars/…` (S3 no se llama) |
| BAR sin Stripe cierre + reserva tercero | Sí | CANCELLED, guestName/tercero intactos |
| BAR Stripe 409 + assistance | Sí | doble request |
| Assistance idempotencia (persistencia) | Parcial | dos requests OK; no exige mismo `requestId` |
| CommercialLead persistencia/honeypot/idempotencia/dedupe | Sí | |
| Concurrencia + dedupe CommercialLead | Sí | |
| Persistencia lead ante fallo correo | Sí | mail **mock** rechazado |
| Sin creación automática BAR | Sí | |
| Concurrencia deletes USER | Sí | advisory lock |
| Rollback / clearRevoked ante fallo | Sí | fallo forzado en `enqueueKeys` (mock de storage) |
| Permisos admin commercial leads | Unitario en suite IT | `PermissionsGuard` (sin HTTP) |
| Medallas/recompensas terceros | Parcial | colección sí; medallas/recompensas dedicadas no aisladas |
| Cancelación Stripe real | No | aislado / no implementado en IT |
| Borrado S3/MinIO real | No | solo outbox DB; storage mock |
| Correo real | No | mock / `MAIL_ENABLED=false` |

## Comando de validación final (propietario)

```powershell
Set-Location C:\Users\Beto\Documents\vesper\backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-2-final-validation.ps1
```

Requisito: `$env:DRINKQUEST_TEST_DATABASE_URL` ya definida en la misma sesión externa.

**No** usar `fase6-2-run.ps1` ni `migrate resolve --rolled-back` en esta continuación.

## Pendiente tras la corrida

- [ ] Pegar/consolidar log de `docs/FASE6_2_IT_RUN_LOG.md`
- [ ] Confirmar IT ×2 + unit OK
- [ ] Cierre analítico de Fase 6.2 (autorización del propietario)
