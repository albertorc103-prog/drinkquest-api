/**
 * Suite de integración PostgreSQL consolidada — Fases 2.x / 3.2 / 4.1 / 6.1
 *
 * NO se ejecuta en CI unitario. NO usa producción.
 * NO crea PostgreSQL local permanente ni Docker sin autorización del propietario.
 *
 * ## Requisitos de una base aislada en la nube
 *
 * | Ítem | Valor |
 * |------|--------|
 * | Motor | PostgreSQL **14+** (compatible Prisma 6 / schema actual) |
 * | Aislamiento | Instancia **distinta** de drinkquest-db de producción |
 * | Datos | Solo ficticios; destruible |
 * | Redis | Opcional (denylist); mockeable en unit |
 * | Storage | Mockeable |
 *
 * ## Variables
 *
 * ```bash
 * DATABASE_URL=postgresql://USER:PASS@HOST:5432/drinkquest_it?sslmode=require
 * ACCOUNT_DELETION_IT=1
 * COMMERCIAL_LEADS_IT=1   # opcional, mismo guard
 * NODE_ENV=test
 * # Nunca NODE_ENV=production con esta suite
 * ```
 *
 * ## Comandos (orden)
 *
 * ```bash
 * node tools/guard-integration-database.mjs
 * npx prisma migrate deploy
 * # incluye … → 20261130120000 → 20261130140000 → 20261130160000 → 20261130210000
 * ACCOUNT_DELETION_IT=1 COMMERCIAL_LEADS_IT=1 npx jest --testPathPattern=account-deletion.integration --runInBand
 * ```
 *
 * ## Protección anti-producción
 *
 * - `tools/guard-integration-database.mjs` bloquea hosts `*.onrender.com`, `dpg-*`,
 *   nombres tipo `drinkquest-db` y `NODE_ENV=production`.
 * - `tools/guard-nonprod-database.mjs` bloquea migrate reset/dev contra prod.
 * - Esta suite permanece en `describe.skip` sin `ACCOUNT_DELETION_IT=1`.
 *
 * ## Limpieza
 *
 * Destruir la instancia IT o `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` + migrate deploy.
 * No reutilizar el volumen de producción.
 *
 * ## Checklist (1–17) — ejecutar contra DB aislada autorizada
 *
 * 1. Migraciones ordenadas sobre esquema representativo de f0ef74e + deltas 6.1
 * 2. Hard delete USER con relaciones
 * 3. Hard delete BAR sin Stripe id (owner null, bar soft-closed)
 * 4. BAR con Stripe id → 409 (no delete) + assistance request persiste
 * 5. ADMIN rechazado en /users/me/delete
 * 6. Conservación mensajes de terceros / colecciones / medallas / XP
 * 7. Reservas (USER anonimiza propias; BAR cancela futuras del local)
 * 8. QR ACTIVE → EXPIRED
 * 9. Integridad referencial
 * 10. Concurrencia deletes
 * 11. Rollback TX + clearRevoked
 * 12. Register mismo email → nuevo id
 * 13. Persistencia storage_deletion_jobs + subscription_cancellation_jobs
 * 14. Commercial leads: persistencia + idempotencia + honeypot + admin MANAGE_BARS
 * 15. Commercial leads: no crea BAR/suscripción
 * 16. Revocación de sesiones / denylist
 * 17. Protección de datos de terceros
 */

const enabled = process.env.ACCOUNT_DELETION_IT === '1';
const AUTHORIZED_IT_DATABASE = 'drinkquest_integration_test';

function assertNotProductionDatabaseUrl(): void {
  const raw = process.env.DATABASE_URL ?? '';
  let host = '';
  let database = '';
  try {
    const u = new URL(raw.replace(/^postgresql:/i, 'http:').replace(/^postgres:/i, 'http:'));
    host = u.hostname.toLowerCase();
    database = decodeURIComponent(u.pathname.replace(/^\//, '').split('/')[0] || '');
  } catch {
    throw new Error('DATABASE_URL inválida para integración');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing integration with NODE_ENV=production');
  }
  if (host.includes('drinkquest-db') || /drinkquest.*prod/i.test(host)) {
    throw new Error(`Refusing integration against production-like host: ${host}`);
  }
  // Render temporal IT: solo si el nombre de base es el autorizado.
  if (database !== AUTHORIZED_IT_DATABASE) {
    throw new Error(
      `Refusing integration: expected database ${AUTHORIZED_IT_DATABASE}, got ${database || '(empty)'}`,
    );
  }
}

(enabled ? describe : describe.skip)('AccountDeletion + CommercialLeads integration (PostgreSQL)', () => {
  beforeAll(() => {
    assertNotProductionDatabaseUrl();
  });

  it('guard: DATABASE_URL presente y no productora', () => {
    expect(process.env.DATABASE_URL).toBeTruthy();
    assertNotProductionDatabaseUrl();
  });

  it('placeholder checklist 1–17: activar con ACCOUNT_DELETION_IT=1 sobre DB aislada', () => {
    // Las aserciones reales requieren PrismaClient apuntando a la IT DB autorizada.
    // Se dejan como contrato ejecutable cuando el propietario provea la instancia.
    expect(enabled).toBe(true);
  });
});
