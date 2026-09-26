import { describe, expect, it, vi } from 'vitest';
import {
  recoverPublishDelivery,
  recoverCommentDelivery,
  recoverMetaCheckDelivery,
} from './queue-recovery';

describe('queue-recovery (Phase 1, 2, 50)', () => {
  it('skips recovery if job is currently active or waiting in BullMQ', async () => {
    const queue = {
      getJob: vi.fn().mockResolvedValue({
        getState: vi.fn().mockResolvedValue('active'),
        remove: vi.fn(),
      }),
    };
    const db = {
      scheduledPost: { findUnique: vi.fn() },
    };
    const redis = { publish: vi.fn() };

    const result = await recoverPublishDelivery(db as any, queue as any, redis as any, {
      postId: 'post-1',
      revision: 1,
      scheduledFor: new Date(),
    });

    expect(result.status).toBe('skipped_active');
    expect(queue.getJob).toHaveBeenCalledWith('publish-post-1-1');
    expect(db.scheduledPost.findUnique).not.toHaveBeenCalled();
    expect(redis.publish).not.toHaveBeenCalled();
  });

  it('removes terminal job (completed/failed), rearms outbox, and publishes outbox:notify when post is still QUEUED without object ID', async () => {
    const removeFn = vi.fn().mockResolvedValue(undefined);
    const queue = {
      getJob: vi.fn().mockResolvedValue({
        getState: vi.fn().mockResolvedValue('completed'),
        remove: removeFn,
      }),
    };
    const db = {
      scheduledPost: {
        findUnique: vi.fn().mockResolvedValue({
          status: 'QUEUED',
          facebookObjectId: null,
          revision: 2,
        }),
      },
      outboxEvent: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const redis = { publish: vi.fn().mockResolvedValue(1) };

    const result = await recoverPublishDelivery(db as any, queue as any, redis as any, {
      postId: 'post-2',
      revision: 2,
      scheduledFor: new Date(),
    });

    expect(result.status).toBe('recovered');
    expect(removeFn).toHaveBeenCalledTimes(1);
    expect(db.outboxEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { dedupeKey: 'post-publish:post-2:rev:2' },
        data: expect.objectContaining({ status: 'PENDING' }),
      }),
    );
    expect(redis.publish).toHaveBeenCalledWith('outbox:notify', '1');
  });

  it('redrives outbox when BullMQ job is missing and post is QUEUED', async () => {
    const queue = {
      getJob: vi.fn().mockResolvedValue(null),
    };
    const db = {
      scheduledPost: {
        findUnique: vi.fn().mockResolvedValue({
          status: 'QUEUED',
          facebookObjectId: null,
          revision: 1,
        }),
      },
      outboxEvent: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const redis = { publish: vi.fn().mockResolvedValue(1) };

    const result = await recoverPublishDelivery(db as any, queue as any, redis as any, {
      postId: 'post-missing',
      revision: 1,
      scheduledFor: new Date(),
    });

    expect(result.status).toBe('recovered');
    expect(db.outboxEvent.updateMany).toHaveBeenCalledTimes(1);
    expect(redis.publish).toHaveBeenCalledWith('outbox:notify', '1');
  });

  it('skips recovery if post already has a facebookObjectId', async () => {
    const queue = {
      getJob: vi.fn().mockResolvedValue(null),
    };
    const db = {
      scheduledPost: {
        findUnique: vi.fn().mockResolvedValue({
          status: 'QUEUED',
          facebookObjectId: 'fb_existing_123',
          revision: 1,
        }),
      },
      outboxEvent: {
        updateMany: vi.fn(),
      },
    };
    const redis = { publish: vi.fn() };

    const result = await recoverPublishDelivery(db as any, queue as any, redis as any, {
      postId: 'post-done',
      revision: 1,
      scheduledFor: new Date(),
    });

    expect(result.status).toBe('skipped_ineligible');
    expect(db.outboxEvent.updateMany).not.toHaveBeenCalled();
    expect(redis.publish).not.toHaveBeenCalled();
  });

  it('recovers stuck COMMENT_PENDING delivery but strictly skips COMMENT_AMBIGUOUS_WRITE', async () => {
    const queue = {
      getJob: vi.fn().mockResolvedValue(null),
    };
    const dbAmbiguous = {
      scheduledPost: {
        findUnique: vi.fn().mockResolvedValue({
          status: 'COMMENT_PENDING',
          facebookObjectId: 'fb_obj',
          facebookCommentId: null,
          lastErrorCode: 'COMMENT_AMBIGUOUS_WRITE',
          revision: 1,
          firstComment: 'Hello',
        }),
      },
      outboxEvent: { updateMany: vi.fn() },
    };
    const redis = { publish: vi.fn() };

    // Ambiguous write must NOT be automatically redriven
    const skipped = await recoverCommentDelivery(dbAmbiguous as any, queue as any, redis as any, {
      postId: 'post-amb',
      revision: 1,
      scheduledFor: new Date(),
    });
    expect(skipped.status).toBe('skipped_ineligible');
    if (skipped.status === 'skipped_ineligible') {
      expect(skipped.reason).toBe('comment_ambiguous_write_must_not_auto_retry');
    }

    // Normal comment delivery is safely redriven
    const dbNormal = {
      scheduledPost: {
        findUnique: vi.fn().mockResolvedValue({
          status: 'COMMENT_PENDING',
          facebookObjectId: 'fb_obj',
          facebookCommentId: null,
          lastErrorCode: 'META_TRANSIENT',
          revision: 1,
          firstComment: 'Hello',
        }),
      },
      outboxEvent: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    const recovered = await recoverCommentDelivery(dbNormal as any, queue as any, redis as any, {
      postId: 'post-normal',
      revision: 1,
      scheduledFor: new Date(),
    });
    expect(recovered.status).toBe('recovered');
    expect(dbNormal.outboxEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { dedupeKey: 'post-comment:post-normal:rev:1' },
      }),
    );
    expect(redis.publish).toHaveBeenCalledWith('outbox:notify', '1');
  });

  it('recovers stuck meta check delivery for posts in PROCESSING_MEDIA', async () => {
    const queue = {
      getJob: vi.fn().mockResolvedValue(null),
    };
    const db = {
      scheduledPost: {
        findUnique: vi.fn().mockResolvedValue({
          status: 'PROCESSING_MEDIA',
          facebookObjectId: 'fb_video_1',
          revision: 2,
        }),
      },
      outboxEvent: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const redis = { publish: vi.fn().mockResolvedValue(1) };

    const result = await recoverMetaCheckDelivery(db as any, queue as any, redis as any, {
      postId: 'post-check',
      revision: 2,
      round: 3,
      scheduledFor: new Date(),
    });

    expect(result.status).toBe('recovered');
    expect(db.outboxEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { dedupeKey: 'post-media-check:post-check:rev:2:round:3' },
      }),
    );
    expect(redis.publish).toHaveBeenCalledWith('outbox:notify', '1');
  });
});
