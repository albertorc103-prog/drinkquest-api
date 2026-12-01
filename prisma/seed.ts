import { PrismaClient, Role } from '@prisma/client';
import { hashPassword } from '../src/common/utils/crypto.util';
import { CATEGORIES, DEMO_DRINKS } from './data/catalog-drinks';

const prisma = new PrismaClient();

async function seedDemoDrinksIfEmpty(): Promise<number> {
  const drinkCount = await prisma.drink.count({ where: { deletedAt: null } });
  if (drinkCount > 0) {
    console.log(`⏭️  Drinks table already has ${drinkCount} records — skipping demo drinks.`);
    return 0;
  }

  for (const cat of CATEGORIES) {
    await prisma.drinkCategory.upsert({
      where: { slug: cat.slug },
      create: cat,
      // Existente: conservar name/sortOrder ya configurados.
      update: {},
    });
  }

  const categoryMap = Object.fromEntries(
    (await prisma.drinkCategory.findMany({ where: { deletedAt: null } })).map((c: { slug: string; id: string }) => [
      c.slug,
      c.id,
    ]),
  );

  for (const d of DEMO_DRINKS) {
    const categoryId = categoryMap[d.categorySlug];
    if (!categoryId) {
      throw new Error(`Missing category slug: ${d.categorySlug}`);
    }

    await prisma.drink.create({
      data: {
        legacyId: d.legacyId,
        slug: d.slug,
        name: d.name,
        categoryId,
        rarity: d.rarity,
        description: d.description,
        ingredients: d.ingredients,
        imageUrl: d.imageUrl || null,
        imageKey: d.imageKey,
        xpReward: d.xpReward,
        baseAlcohol: d.baseAlcohol,
        containsMezcal: d.containsMezcal ?? false,
        isPalomaFamily: d.isPalomaFamily ?? false,
      },
    });
  }

  console.log(`✅ Seeded ${DEMO_DRINKS.length} demo drinks across ${CATEGORIES.length} categories.`);
  return DEMO_DRINKS.length;
}

async function seedMissionsAndAchievements(): Promise<void> {
  const missions = [
    {
      slug: 'first-qr',
      title: 'Primer escaneo',
      description: 'Escanea tu primer QR en un bar',
      triggerKey: 'first_unlock',
      targetCount: 1,
      xpReward: 50,
    },
    {
      slug: 'qr-explorer',
      title: 'Explorador',
      description: 'Escanea 5 códigos QR',
      triggerKey: 'qr_unlock',
      targetCount: 5,
      xpReward: 150,
    },
    {
      slug: 'social-butterfly',
      title: 'Mariposa social',
      description: 'Consigue 3 amigos',
      triggerKey: 'friend_count',
      targetCount: 3,
      xpReward: 100,
    },
  ];
  for (const m of missions) {
    await prisma.mission.upsert({
      where: { slug: m.slug },
      create: m,
      // Existente: no sobrescribir título/descripción/config personalizada.
      update: {},
    });
  }

  const achievements = [
    {
      slug: 'first-drink',
      title: 'Primera copa',
      description: 'Desbloquea tu primera bebida',
      triggerKey: 'first_unlock',
      xpReward: 100,
    },
    {
      slug: 'collector-10',
      title: 'Coleccionista',
      description: '10 bebidas desbloqueadas',
      triggerKey: 'unlock_count_10',
      xpReward: 250,
    },
  ];
  for (const a of achievements) {
    await prisma.achievement.upsert({
      where: { slug: a.slug },
      create: a,
      // Existente: no sobrescribir título/descripción/config personalizada.
      update: {},
    });
  }
}

/**
 * Usuario administrador de plataforma.
 * - Rol SUPER_ADMIN → permisos `*` (todos) vía enrichJwtAuthClaims en auth.
 * - La app Android mapea SUPER_ADMIN / ADMIN + isAdmin al panel administrativo.
 */
async function seedAdminUser(): Promise<string> {
  const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@drinkquest.app';
  const adminPass = process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMeAdmin123!';
  const resetPassword = process.env.SEED_ADMIN_RESET_PASSWORD === 'true';
  const existing = await prisma.user.findUnique({ where: { email: adminEmail } });

  // Alta nueva: solo aquí se aplica el hash del bootstrap.
  if (!existing) {
    const passwordHash = await hashPassword(adminPass);
    await prisma.user.create({
      data: {
        email: adminEmail,
        passwordHash,
        displayName: 'DrinkQuest Admin',
        role: Role.SUPER_ADMIN,
        emailVerified: true,
        emailVerifiedAt: new Date(),
      },
    });
    console.log(`✅ Admin creado: ${adminEmail} rol=SUPER_ADMIN`);
    return adminEmail;
  }

  // Existente: no tocar passwordHash salvo SEED_ADMIN_RESET_PASSWORD=true.
  // No degradar ni forzar displayName. Solo elevar USER → SUPER_ADMIN.
  const update: {
    role?: Role;
    emailVerified?: boolean;
    emailVerifiedAt?: Date | null;
    passwordHash?: string;
  } = {
    emailVerified: true,
    emailVerifiedAt: existing.emailVerifiedAt ?? new Date(),
  };

  if (existing.role === Role.USER || existing.role === Role.BAR) {
    console.warn(
      `⚠️  ${adminEmail} tenía rol ${existing.role}; se elevará a SUPER_ADMIN (sin reset de password salvo flag).`,
    );
    update.role = Role.SUPER_ADMIN;
  }
  // ADMIN / SUPER_ADMIN: conservar rol tal cual (permisos derivados del rol).

  if (resetPassword) {
    update.passwordHash = await hashPassword(adminPass);
    console.warn(`⚠️  SEED_ADMIN_RESET_PASSWORD=true — password hash renovado para ${adminEmail}`);
  }

  await prisma.user.update({
    where: { id: existing.id },
    data: update,
  });
  console.log(
    `✅ Admin existente conservado: ${adminEmail} rol=${existing.role}` +
      (update.role ? `→${update.role}` : '') +
      (resetPassword ? ' (password reset)' : ' (password intacto)'),
  );
  return adminEmail;
}

async function main() {
  console.log('🌱 Seeding DrinkQuest...');

  const drinksSeeded = await seedDemoDrinksIfEmpty();
  await seedMissionsAndAchievements();
  const adminEmail = await seedAdminUser();

  console.log(`✅ Seed complete — drinks added: ${drinksSeeded}, admin: ${adminEmail}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
