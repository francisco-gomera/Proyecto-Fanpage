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

export async function releasePostsForValidatedMedia(
  tx: Prisma.TransactionClient,
  mediaAssetId: string,
  now = new Date(),
) {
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

  let releasedCount = 0;
  for (const post of posts) {
    const publishAt = post.scheduledFor && post.scheduledFor > now ? post.scheduledFor : now;

    const dueNow = publishAt <= now;

    const changed = await tx.scheduledPost.updateMany({
      where: {
        id: post.id,
        revision: post.revision,
        facebookObjectId: null,
        status: {
          in: ['WAITING_MEDIA', 'SCHEDULED', 'QUEUED'],
        },
      },
      data: {
        status: dueNow ? 'QUEUED' : 'SCHEDULED',
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });

    if (changed.count !== 1) continue;
    releasedCount++;

    await ensureOutboxEvent(tx, {
      dedupeKey: outboxKeys.publish(post.id, post.revision),
      eventType: 'POST_PUBLISH',
      aggregateType: 'ScheduledPost',
      aggregateId: post.id,
      payload: {
        postId: post.id,
        revision: post.revision,
        scheduledFor: publishAt.toISOString(),
      },
      scheduledFor: publishAt,
    });
  }

  return releasedCount;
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
