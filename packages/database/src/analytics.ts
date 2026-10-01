import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';

export type DailyViewUpsertItem = {
  facebookPageId: string;
  metricDate: Date;
  viewsCount?: bigint | number | null;
  followersCount?: number | null;
  collectedAt?: Date;
};

export type ContentMetricUpsertItem = {
  facebookPageId: string;
  providerPostId: string;
  providerCreatedAt: Date;
  likeCount: number;
  commentCount: number;
  lastSeenAt: Date;
  lastSyncedAt: Date;
};

export async function bulkUpsertDailyViews(
  db: PrismaClient | Prisma.TransactionClient,
  items: DailyViewUpsertItem[],
  batchSize = 500,
): Promise<number> {
  if (items.length === 0) return 0;

  let totalUpserted = 0;

  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    const now = new Date();

    const values = chunk.map((item) => {
      const id = randomUUID();
      const collectedAt = item.collectedAt ?? now;
      const viewsBigInt =
        item.viewsCount !== undefined && item.viewsCount !== null
          ? BigInt(item.viewsCount)
          : null;
      const followersInt =
        item.followersCount !== undefined && item.followersCount !== null
          ? Number(item.followersCount)
          : null;

      return Prisma.sql`(${id}, ${item.facebookPageId}, ${item.metricDate}, ${viewsBigInt}, ${followersInt}, ${collectedAt}, ${now}, ${now})`;
    });

    const query = Prisma.sql`
      INSERT INTO "FacebookPageAnalyticsDaily" (
        "id",
        "facebookPageId",
        "metricDate",
        "viewsCount",
        "followersCount",
        "collectedAt",
        "createdAt",
        "updatedAt"
      )
      VALUES ${Prisma.join(values, ', ')}
      ON CONFLICT ("facebookPageId", "metricDate") DO UPDATE SET
        "viewsCount" = COALESCE(EXCLUDED."viewsCount", "FacebookPageAnalyticsDaily"."viewsCount"),
        "followersCount" = COALESCE(EXCLUDED."followersCount", "FacebookPageAnalyticsDaily"."followersCount"),
        "collectedAt" = EXCLUDED."collectedAt",
        "updatedAt" = NOW()
    `;

    const count = await db.$executeRaw(query);
    totalUpserted += count;
  }

  return totalUpserted;
}

export async function bulkUpsertContentMetrics(
  db: PrismaClient | Prisma.TransactionClient,
  items: ContentMetricUpsertItem[],
  batchSize = 500,
): Promise<number> {
  if (items.length === 0) return 0;

  let totalUpserted = 0;

  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    const now = new Date();

    const values = chunk.map((item) => {
      const id = randomUUID();
      return Prisma.sql`(${id}, ${item.facebookPageId}, ${item.providerPostId}, ${item.providerCreatedAt}, ${item.likeCount}, ${item.commentCount}, ${item.lastSeenAt}, ${item.lastSyncedAt}, ${now}, ${now})`;
    });

    const query = Prisma.sql`
      INSERT INTO "FacebookPageContentMetric" (
        "id",
        "facebookPageId",
        "providerPostId",
        "providerCreatedAt",
        "likeCount",
        "commentCount",
        "lastSeenAt",
        "lastSyncedAt",
        "createdAt",
        "updatedAt"
      )
      VALUES ${Prisma.join(values, ', ')}
      ON CONFLICT ("facebookPageId", "providerPostId") DO UPDATE SET
        "providerCreatedAt" = EXCLUDED."providerCreatedAt",
        "likeCount" = EXCLUDED."likeCount",
        "commentCount" = EXCLUDED."commentCount",
        "lastSeenAt" = EXCLUDED."lastSeenAt",
        "lastSyncedAt" = EXCLUDED."lastSyncedAt",
        "updatedAt" = NOW()
    `;

    const count = await db.$executeRaw(query);
    totalUpserted += count;
  }

  return totalUpserted;
}
