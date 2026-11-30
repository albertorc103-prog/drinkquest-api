import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const total = await prisma.placeReview.count();
  const dupGroups = await prisma.$queryRawUnsafe(`
    SELECT user_id::text AS user_id,
           COALESCE(google_place_id, 'bar:' || bar_id::text) AS place_key,
           COUNT(*)::int AS n
    FROM place_reviews
    GROUP BY 1, 2
    HAVING COUNT(*) > 1
    ORDER BY n DESC
    LIMIT 50
  `);
  const dupSummary = await prisma.$queryRawUnsafe(`
    SELECT
      (SELECT COUNT(*)::int FROM (
         SELECT 1 FROM place_reviews
         GROUP BY user_id, COALESCE(google_place_id, 'bar:' || bar_id::text)
         HAVING COUNT(*) > 1
       ) g) AS duplicate_groups,
      (SELECT COUNT(DISTINCT user_id)::int FROM (
         SELECT user_id FROM place_reviews
         GROUP BY user_id, COALESCE(google_place_id, 'bar:' || bar_id::text)
         HAVING COUNT(*) > 1
       ) u) AS affected_users
  `);
  console.log(JSON.stringify({ total, dupSummary, dupGroups }, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
