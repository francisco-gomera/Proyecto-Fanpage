import { PrismaClient, rearmOutboxEvent, ensureOutboxEvent } from '@fanpage/database';
import { Queue } from 'bullmq';
import { jobIds, outboxKeys } from '@fanpage/contracts';
import type IORedis from 'ioredis';

export type RecoveryResult =
  | { status: 'skipped_active'; jobId: string }
  | { status: 'recovered'; jobId: string; action: 'removed_and_rearmed' | 'rearmed' | 'ensured' }
  | { status: 'skipped_ineligible'; reason: string };

/**
 * Recovers a stuck publish job where Outbox may be marked PUBLISHED, but the BullMQ
 * job was lost, completed without executing, or failed, while the post remains QUEUED.
 */
export async function recoverPublishDelivery(
  db: PrismaClient,
  queue: Queue,
  redisPublisher: IORedis | null,
  params: {
    postId: string;
    revision: number;
    scheduledFor: Date;
  },
): Promise<RecoveryResult> {
  const jobId = jobIds.publish(params.postId, params.revision);
  const job = await queue.getJob(jobId);
  const state = job ? await job.getState() : 'missing';

  if (
    state === 'active' ||
    state === 'waiting' ||
    state === 'delayed' ||
    state === 'prioritized' ||
    state === 'waiting-children'
  ) {
    return { status: 'skipped_active', jobId };
  }

  const post = await db.scheduledPost.findUnique({
    where: { id: params.postId },
    select: { status: true, facebookObjectId: true, revision: true },
  });

  if (
    !post ||
    post.revision !== params.revision ||
    post.status !== 'QUEUED' ||
    post.facebookObjectId !== null
  ) {
    return {
      status: 'skipped_ineligible',
      reason: 'post_not_queued_or_already_has_facebook_object',
    };
  }

  let action: 'removed_and_rearmed' | 'rearmed' | 'ensured' = 'rearmed';
  if (job && (state === 'completed' || state === 'failed')) {
    try {
      await job.remove();
      action = 'removed_and_rearmed';
    } catch {
      // Best effort removal
    }
  }

  const dedupeKey = outboxKeys.publish(params.postId, params.revision);
  const rearmedCount = await rearmOutboxEvent(db, {
    dedupeKey,
    scheduledFor: new Date(),
  });

  if (rearmedCount === 0) {
    await ensureOutboxEvent(db, {
      dedupeKey,
      eventType: 'POST_PUBLISH',
      aggregateType: 'ScheduledPost',
      aggregateId: params.postId,
      payload: {
        postId: params.postId,
        revision: params.revision,
        scheduledFor: null,
      },
      scheduledFor: new Date(),
    });
    action = 'ensured';
  }

  if (redisPublisher) {
    try {
      await redisPublisher.publish('outbox:notify', '1');
    } catch {
      // Fallback polling will handle it
    }
  }

  return { status: 'recovered', jobId, action };
}

/**
 * Recovers a stuck first comment job where the post is COMMENT_PENDING and has an object ID
 * but no comment ID, excluding COMMENT_AMBIGUOUS_WRITE.
 */
export async function recoverCommentDelivery(
  db: PrismaClient,
  queue: Queue,
  redisPublisher: IORedis | null,
  params: {
    postId: string;
    revision: number;
    scheduledFor: Date;
  },
): Promise<RecoveryResult> {
  const jobId = jobIds.comment(params.postId, params.revision);
  const job = await queue.getJob(jobId);
  const state = job ? await job.getState() : 'missing';

  if (
    state === 'active' ||
    state === 'waiting' ||
    state === 'delayed' ||
    state === 'prioritized' ||
    state === 'waiting-children'
  ) {
    return { status: 'skipped_active', jobId };
  }

  const post = await db.scheduledPost.findUnique({
    where: { id: params.postId },
    select: {
      status: true,
      facebookObjectId: true,
      facebookCommentId: true,
      lastErrorCode: true,
      revision: true,
      firstComment: true,
    },
  });

  if (
    !post ||
    post.revision !== params.revision ||
    post.status !== 'COMMENT_PENDING' ||
    !post.facebookObjectId ||
    post.facebookCommentId !== null ||
    !post.firstComment?.trim()
  ) {
    return { status: 'skipped_ineligible', reason: 'not_comment_pending_or_missing_post_object' };
  }

  if (post.lastErrorCode === 'COMMENT_AMBIGUOUS_WRITE') {
    return {
      status: 'skipped_ineligible',
      reason: 'comment_ambiguous_write_must_not_auto_retry',
    };
  }

  let action: 'removed_and_rearmed' | 'rearmed' | 'ensured' = 'rearmed';
  if (job && (state === 'completed' || state === 'failed')) {
    try {
      await job.remove();
      action = 'removed_and_rearmed';
    } catch {
      // Best effort removal
    }
  }

  const dedupeKey = outboxKeys.comment(params.postId, params.revision);
  const rearmedCount = await rearmOutboxEvent(db, {
    dedupeKey,
    scheduledFor: new Date(),
  });

  if (rearmedCount === 0) {
    await ensureOutboxEvent(db, {
      dedupeKey,
      eventType: 'POST_COMMENT',
      aggregateType: 'ScheduledPost',
      aggregateId: params.postId,
      payload: {
        postId: params.postId,
        revision: params.revision,
      },
      scheduledFor: new Date(),
    });
    action = 'ensured';
  }

  if (redisPublisher) {
    try {
      await redisPublisher.publish('outbox:notify', '1');
    } catch {
      // Fallback polling will handle it
    }
  }

  return { status: 'recovered', jobId, action };
}

/**
 * Recovers a stuck Meta video status check for a post in PROCESSING_MEDIA.
 */
export async function recoverMetaCheckDelivery(
  db: PrismaClient,
  queue: Queue,
  redisPublisher: IORedis | null,
  params: {
    postId: string;
    revision: number;
    round: number;
    scheduledFor: Date;
  },
): Promise<RecoveryResult> {
  const jobId = jobIds.metaCheck(params.postId, params.revision, params.round);
  const job = await queue.getJob(jobId);
  const state = job ? await job.getState() : 'missing';

  if (
    state === 'active' ||
    state === 'waiting' ||
    state === 'delayed' ||
    state === 'prioritized' ||
    state === 'waiting-children'
  ) {
    return { status: 'skipped_active', jobId };
  }

  const post = await db.scheduledPost.findUnique({
    where: { id: params.postId },
    select: { status: true, facebookObjectId: true, revision: true },
  });

  if (
    !post ||
    post.revision !== params.revision ||
    post.status !== 'PROCESSING_MEDIA' ||
    !post.facebookObjectId
  ) {
    return { status: 'skipped_ineligible', reason: 'not_in_processing_media_or_missing_object' };
  }

  let action: 'removed_and_rearmed' | 'rearmed' | 'ensured' = 'rearmed';
  if (job && (state === 'completed' || state === 'failed')) {
    try {
      await job.remove();
      action = 'removed_and_rearmed';
    } catch {
      // Best effort removal
    }
  }

  const dedupeKey = outboxKeys.metaCheck(params.postId, params.revision, params.round);
  const rearmedCount = await rearmOutboxEvent(db, {
    dedupeKey,
    scheduledFor: new Date(),
  });

  if (rearmedCount === 0) {
    await ensureOutboxEvent(db, {
      dedupeKey,
      eventType: 'POST_MEDIA_CHECK',
      aggregateType: 'ScheduledPost',
      aggregateId: params.postId,
      payload: {
        postId: params.postId,
        revision: params.revision,
        round: params.round,
      },
      scheduledFor: new Date(),
    });
    action = 'ensured';
  }

  if (redisPublisher) {
    try {
      await redisPublisher.publish('outbox:notify', '1');
    } catch {
      // Fallback polling will handle it
    }
  }

  return { status: 'recovered', jobId, action };
}
