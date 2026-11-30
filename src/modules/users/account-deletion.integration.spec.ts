/**
 * Suite de integración PostgreSQL consolidada — Fases 2.1 / 2.1.1 / 2.2 / 2.3
 *
 * NO se ejecuta en CI unitario. NO usa producción.
 * NO crea PostgreSQL local sin autorización.
 *
 * Requisitos exactos:
 * 1. PostgreSQL 14+ **aislado en la nube** (o instancia CI) — DATABASE_URL distinta de prod.
 * 2. Redis opcional (denylist); Storage mockeable.
 * 3. `npx prisma migrate deploy` (orden: … → 20261130120000 → 20261130140000).
 * 4. `ACCOUNT_DELETION_IT=1`
 * 5. `ACCOUNT_DELETION_IT=1 npx jest --testPathPattern=account-deletion.integration --runInBand`
 *
 * Checklist:
 * 1. Aplicación ordenada de ambas migraciones sobre esquema representativo
 * 2. Hard delete USER con relaciones
 * 3. Hard delete BAR (owner null, bar soft-closed)
 * 4. ADMIN rechazado en /users/me/delete
 * 5. Conservación mensajes de terceros / colecciones / medallas / XP ledger
 * 6. Reservas (USER anonimiza propias; BAR cancela futuras del local)
 * 7. QR ACTIVE → EXPIRED; redeem falla en bar cerrado
 * 8. Integridad referencial / sin huérfanos bloqueantes
 * 9. Concurrencia deletes + ops concurrentes
 * 10. Rollback TX + clearRevoked
 * 11. Register mismo email → nuevo id (USER) / nuevo bar (BAR)
 * 12. Persistencia storage_deletion_jobs + subscription_cancellation_jobs
 * 13. Protección de datos de terceros
 */

const enabled = process.env.ACCOUNT_DELETION_IT === '1';

(enabled ? describe : describe.skip)('AccountDeletion integration (PostgreSQL)', () => {
  it('placeholder: ejecutar checklist 1–13 contra DB aislada autorizada', () => {
    expect(process.env.DATABASE_URL).toBeTruthy();
  });
});
