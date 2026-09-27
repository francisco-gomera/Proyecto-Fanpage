import { randomUUID } from 'node:crypto';
import { Prisma, MediaStatus } from '@prisma/client';
import { outboxKeys, OutboxEventType, OutboxPayload } from '@fanpage/contracts';

export type LockedMedia = {
  id: string;
  workspaceId: string;
  status: MediaStatus;
};

export async function lockMedia(
  tx: Prisma.TransactionClient,
  mediaAssetId: string,
  workspaceId: string,
): Promise<LockedMedia | null> {
  const rows = await tx.$queryRaw<LockedMedia[]>`
    SELECT
      "id",
      "workspaceId",
      "status"
    FROM "MediaAsset"
    WHERE
      "id" = ${mediaAssetId}
      AND "workspaceId" = ${workspaceId}
    FOR UPDATE
  `;

  return rows[0] ?? null;
}

export async function ensureOutboxEvent(
  tx: Prisma.TransactionClient,
  params: {
    dedupeKey: string;
    eventType: OutboxEventType;
    aggregateType: string;
    aggregateId: string;
    payload: OutboxPayload | Record<string, unknown>;
    scheduledFor: Date;
  },
) {
  const existing = await tx.outboxEvent.findUnique({
    where: { dedupeKey: params.dedupeKey },
  });

  if (existing) {
    if (existing.status === 'FAILED') {
      return tx.outboxEvent.update({
        where: { id: existing.id },
        data: {
          status: 'PENDING',
          attempts: 0,
          lastError: null,
          scheduledFor: params.scheduledFor,
          payload: params.payload as Prisma.InputJsonValue,
        },
      });
    }

    return existing;
  }

  return tx.outboxEvent.upsert({
    where: { dedupeKey: params.dedupeKey },
    create: {
      dedupeKey: params.dedupeKey,
      eventType: params.eventType,
      aggregateType: params.aggregateType,
      aggregateId: params.aggregateId,
      payload: params.payload as Prisma.InputJsonValue,
      scheduledFor: params.scheduledFor,
      status: 'PENDING',
    },
    update: {},
  });
}

export type ReleasePostsBulkResult = {
  releasedCount: number;
  queuedCount: number;
  scheduledCount: number;
  outboxCreatedOrRearmedCount: number;
};

async function updatePostsBulk(
  tx: Prisma.TransactionClient,
  items: Array<{ id: string; revision: number; scheduledFor: Date | null }>,
  targetStatus: 'QUEUED' | 'SCHEDULED',
): Promise<Array<{ id: string; revision: number; scheduledFor: Date | null }>> {
  if (items.length === 0) return [];

  // In PostgreSQL, use atomic VALUES query with RETURNING for single-roundtrip CAS execution
  if (typeof (tx as any).$queryRaw === 'function') {
    try {
      const values = items.map((item) => Prisma.sql`(${item.id}::text, ${item.revision}::integer)`);
      const updated = await tx.$queryRaw<
        Array<{ id: string; revision: number; scheduledFor: Date | null }>
      >`
        UPDATE "ScheduledPost" AS p
        SET
          "status" = ${targetStatus}::"PostStatus",
          "lastErrorCode" = NULL,
          "lastErrorMessage" = NULL
        FROM (
          VALUES ${Prisma.join(values)}
        ) AS v("id", "revision")
        WHERE
          p."id" = v."id"
          AND p."revision" = v."revision"
          AND p."facebookObjectId" IS NULL
          AND p."status" IN ('WAITING_MEDIA'::"PostStatus", 'SCHEDULED'::"PostStatus", 'QUEUED'::"PostStatus")
        RETURNING p."id", p."revision", p."scheduledFor"
      `;
      return updated;
    } catch {
      // Fallback below if queryRaw is unsupported or mock
    }
  }

  // Fallback for mock environments or when queryRaw is unavailable:
  const conditions = items.map((item) => ({ id: item.id, revision: item.revision }));
  const res = await tx.scheduledPost.updateMany({
    where: {
      OR: conditions,
      facebookObjectId: null,
      status: { in: ['WAITING_MEDIA', 'SCHEDULED', 'QUEUED'] },
    },
    data: {
      status: targetStatus,
      lastErrorCode: null,
      lastErrorMessage: null,
    },
  });

  if (res.count === items.length) {
    return items;
  }

  // If a subset matched in fallback mode:
  const verified = await tx.scheduledPost.findMany({
    where: {
      id: { in: items.map((i) => i.id) },
      status: targetStatus,
    },
    select: { id: true, revision: true, scheduledFor: true },
  });
  return verified;
}

export async function releasePostsForValidatedMediaBulk(
  tx: Prisma.TransactionClient,
  mediaAssetId: string,
  now = new Date(),
): Promise<ReleasePostsBulkResult> {
  const posts = await tx.scheduledPost.findMany({
    where: {
      mediaAssetId,
      facebookObjectId: null,
      status: {
        in: ['WAITING_MEDIA', 'SCHEDULED', 'QUEUED'],
      },
    },
    select: {
      id: true,
      revision: true,
      scheduledFor: true,
    },
  });

  if (posts.length === 0) {
    return {
      releasedCount: 0,
      queuedCount: 0,
      scheduledCount: 0,
      outboxCreatedOrRearmedCount: 0,
    };
  }

  const dueNowPosts: Array<{ id: string; revision: number; scheduledFor: Date | null }> = [];
  const futurePosts: Array<{ id: string; revision: number; scheduledFor: Date | null }> = [];

  for (const post of posts) {
    const publishAt = post.scheduledFor && post.scheduledFor > now ? post.scheduledFor : now;
    if (publishAt <= now) {
      dueNowPosts.push(post);
    } else {
      futurePosts.push(post);
    }
  }

  // Update in bulk with CAS matching (id, revision)
  const releasedDueNow = await updatePostsBulk(tx, dueNowPosts, 'QUEUED');
  const releasedFuture = await updatePostsBulk(tx, futurePosts, 'SCHEDULED');

  const allReleased = [...releasedDueNow, ...releasedFuture];
  if (allReleased.length === 0) {
    return {
      releasedCount: 0,
      queuedCount: 0,
      scheduledCount: 0,
      outboxCreatedOrRearmedCount: 0,
    };
  }

  // Prepare Outbox rows for released posts only!
  const outboxRows = allReleased.map((post) => {
    const publishAt = post.scheduledFor && post.scheduledFor > now ? post.scheduledFor : now;
    return {
      id: randomUUID(),
      dedupeKey: outboxKeys.publish(post.id, post.revision),
      eventType: 'POST_PUBLISH' as const,
      aggregateType: 'ScheduledPost',
      aggregateId: post.id,
      payload: {
        postId: post.id,
        revision: post.revision,
        scheduledFor: publishAt.toISOString(),
      },
      scheduledFor: publishAt,
      status: 'PENDING' as const,
    };
  });

  const dedupeKeys = outboxRows.map((r) => r.dedupeKey);

  // 1. Bulk rearm any existing FAILED OutboxEvents
  let rearmedCount = 0;
  if (typeof (tx as any).$queryRaw === 'function') {
    try {
      const rearmValues = outboxRows.map(
        (r) =>
          Prisma.sql`(${r.dedupeKey}::text, ${r.scheduledFor}::timestamp, ${JSON.stringify(r.payload)}::jsonb)`,
      );
      const rearmedRows = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE "OutboxEvent" AS o
        SET
          "status" = 'PENDING'::"OutboxEventStatus",
          "attempts" = 0,
          "lastError" = NULL,
          "processedAt" = NULL,
          "scheduledFor" = v."scheduledFor",
          "payload" = v."payload"
        FROM (
          VALUES ${Prisma.join(rearmValues)}
        ) AS v("dedupeKey", "scheduledFor", "payload")
        WHERE
          o."dedupeKey" = v."dedupeKey"
          AND o."status" = 'FAILED'::"OutboxEventStatus"
        RETURNING o."id"
      `;
      rearmedCount = rearmedRows.length;
    } catch {
      // Fallback below
    }
  }

  if (rearmedCount === 0 && typeof (tx.outboxEvent as any).updateMany === 'function') {
    const rearmed = await tx.outboxEvent.updateMany({
      where: {
        dedupeKey: { in: dedupeKeys },
        status: 'FAILED',
      },
      data: {
        status: 'PENDING',
        attempts: 0,
        lastError: null,
        processedAt: null,
      },
    });
    rearmedCount = rearmed.count;
  }

  // 2. Bulk insert new OutboxEvents with skipDuplicates: true
  let createdCount = 0;
  if (typeof (tx.outboxEvent as any).createMany === 'function') {
    const created = await tx.outboxEvent.createMany({
      data: outboxRows,
      skipDuplicates: true,
    });
    createdCount = created.count;
  } else if (typeof (tx.outboxEvent as any).upsert === 'function') {
    // Fallback for mock environments without createMany
    for (const r of outboxRows) {
      await tx.outboxEvent.upsert({
        where: { dedupeKey: r.dedupeKey },
        create: r,
        update: {},
      });
      createdCount++;
    }
  }

  return {
    releasedCount: allReleased.length,
    queuedCount: releasedDueNow.length,
    scheduledCount: releasedFuture.length,
    outboxCreatedOrRearmedCount: rearmedCount + createdCount,
  };
}

export async function releasePostsForValidatedMedia(
  tx: Prisma.TransactionClient,
  mediaAssetId: string,
  now = new Date(),
): Promise<number> {
  const result = await releasePostsForValidatedMediaBulk(tx, mediaAssetId, now);
  return result.releasedCount;
}

export async function rearmOutboxEvent(
  tx: Prisma.TransactionClient,
  params: {
    dedupeKey: string;
    scheduledFor?: Date;
  },
): Promise<number> {
  const result = await tx.outboxEvent.updateMany({
    where: {
      dedupeKey: params.dedupeKey,
    },
    data: {
      status: 'PENDING',
      attempts: 0,
      lastError: null,
      processedAt: null,
      scheduledFor: params.scheduledFor ?? new Date(),
    },
  });

  return result.count;
}
