/**
 * Diagnóstico E.3.5 — Jest mínimo READ ONLY (solo con E35_ASYNC_DIAG_IT=1).
 * No forma parte de la suite account-deletion. Sin fixtures. Sin --forceExit en el runner.
 */
import { PrismaClient } from '@prisma/client';

const enabled = process.env.E35_ASYNC_DIAG_IT === '1';
const AUTHORIZED_IT_DATABASE = 'drinkquest_integration_test';
const PINNED_HOST = 'dpg-dc70vra9lscs73br5j0g-a.ohio-postgres.render.com';

function assertPinnedItUrl(): void {
  const raw = process.env.DATABASE_URL ?? process.env.DRINKQUEST_TEST_DATABASE_URL ?? '';
  let host = '';
  let database = '';
  try {
    const u = new URL(raw.replace(/^postgresql:/i, 'http:').replace(/^postgres:/i, 'http:'));
    host = u.hostname.toLowerCase();
    database = decodeURIComponent(u.pathname.replace(/^\//, '').split('/')[0] || '');
  } catch {
    throw new Error('URL IT inválida');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('NODE_ENV=production prohibido');
  }
  if (host !== PINNED_HOST || database !== AUTHORIZED_IT_DATABASE) {
    throw new Error(`IT no pinneada: ${host}/${database}`);
  }
}

(enabled ? describe : describe.skip)('E.3.5 minimal Prisma RO diagnostic', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    assertPinnedItUrl();
    const url = process.env.DRINKQUEST_TEST_DATABASE_URL || process.env.DATABASE_URL;
    if (!url) throw new Error('Falta URL IT');
    delete process.env.DATABASE_URL;
    prisma = new PrismaClient({
      datasources: { db: { url } },
      log: ['error'],
    });
    process.env.DATABASE_URL = url;
    await prisma.$connect();
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('identidad + SELECT 1 READ ONLY', async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      const rows = await tx.$queryRaw`SELECT current_database() AS db`;
      expect((rows as { db: string }[])[0].db).toBe(AUTHORIZED_IT_DATABASE);
      const one = await tx.$queryRaw`SELECT 1::int AS n`;
      expect((one as { n: number }[])[0].n).toBe(1);
    });
  }, 30_000);
});
