import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PostsService } from './posts.service';

function setup(status = 'COMMENT_FAILED') {
  const post = {
    id: 'p1',
    workspaceId: 'w1',
    revision: 3,
    status,
    facebookObjectId: status === 'COMMENT_FAILED' ? 'video1' : null,
    facebookCommentId: null,
    firstComment: 'Comentario',
  };
  const db = {
    scheduledPost: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    auditEvent: { create: vi.fn().mockResolvedValue({}) },
    outboxEvent: {
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi
        .fn()
        .mockImplementation(({ create }) => Promise.resolve({ ...create, id: 'outbox-1' })),
    },
    $transaction: vi.fn().mockImplementation(async (cb) => {
      if (typeof cb === 'function') {
        return cb(db);
      }
      return Promise.all(cb);
    }),
  };
  const scheduling = {
    assertRetryAvailable: vi.fn().mockResolvedValue(undefined),
    enqueueComment: vi.fn().mockResolvedValue(undefined),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
  const outbox = {
    notifyRelay: vi.fn(),
  };
  const service = new PostsService(db as never, scheduling as never, {} as never, outbox as never);
  vi.spyOn(service, 'get').mockResolvedValue(post as never);
  return { service, db, scheduling, outbox };
}

describe('safe manual retries', () => {
  it('uses a new revision for the comment without reuploading the video', async () => {
    const { service, db, scheduling, outbox } = setup();
    await service.retryComment('u1', 'w1', 'p1');
    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: 'w1',
          revision: 3,
          status: 'COMMENT_FAILED',
          facebookCommentId: null,
        }),
        data: expect.objectContaining({ status: 'COMMENT_PENDING', revision: { increment: 1 } }),
      }),
    );
    expect(db.outboxEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { dedupeKey: 'post-comment:p1:rev:4' },
      }),
    );
    expect(outbox.notifyRelay).toHaveBeenCalledTimes(1);
    expect(scheduling.enqueueComment).not.toHaveBeenCalled();
    expect(scheduling.enqueue).not.toHaveBeenCalled();
  });

  it('rejects republishing when only the comment failed', async () => {
    const { service, scheduling } = setup();
    await expect(service.retryPublish('u1', 'w1', 'p1')).rejects.toThrow('Reintentar comentario');
    expect(scheduling.enqueue).not.toHaveBeenCalled();
  });

  it('does not duplicate an automatic retry already in progress', async () => {
    const { service, db, scheduling } = setup();
    scheduling.assertRetryAvailable.mockRejectedValue(new ConflictException('En curso'));
    await expect(service.retryComment('u1', 'w1', 'p1')).rejects.toThrow('En curso');
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(scheduling.enqueueComment).not.toHaveBeenCalled();
  });

  it('only enqueues one comment when simultaneous requests see the same failed state', async () => {
    const { service, db } = setup();
    db.scheduledPost.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const results = await Promise.allSettled([
      service.retryComment('u1', 'w1', 'p1'),
      service.retryComment('u1', 'w1', 'p1'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(db.outboxEvent.upsert).toHaveBeenCalledTimes(1);
  });

  it('aborts transaction if outbox creation fails', async () => {
    const { service, db } = setup();
    db.outboxEvent.upsert.mockRejectedValue(new Error('DB transaction error'));
    await expect(service.retryComment('u1', 'w1', 'p1')).rejects.toThrow('DB transaction error');
  });

  describe('retryAll bulk operation (Phase 46, 47)', () => {
    it('safely handles mixed failures, retrying ready posts, waiting on processing media, and skipping ambiguous comments and existing facebook objects', async () => {
      const postsInGroup = [
        // 1. Ready publish failure (media VALIDATED) -> QUEUED
        {
          id: 'p1',
          workspaceId: 'w1',
          status: 'PUBLISH_FAILED',
          failureResolution: 'NONE',
          revision: 1,
          facebookObjectId: null,
          mediaAssetId: 'm1',
        },
        // 2. Media still processing -> WAITING_MEDIA
        {
          id: 'p2',
          workspaceId: 'w1',
          status: 'PUBLISH_FAILED',
          failureResolution: 'NONE',
          revision: 1,
          facebookObjectId: null,
          mediaAssetId: 'm2',
        },
        // 3. Media failed -> skipped MEDIA_PROCESSING_FAILED
        {
          id: 'p3',
          workspaceId: 'w1',
          status: 'PUBLISH_FAILED',
          failureResolution: 'NONE',
          revision: 1,
          facebookObjectId: null,
          mediaAssetId: 'm3',
        },
        // 4. facebookObjectId exists -> skipped FACEBOOK_OBJECT_ALREADY_EXISTS
        {
          id: 'p4',
          workspaceId: 'w1',
          status: 'PUBLISH_FAILED',
          failureResolution: 'NONE',
          revision: 1,
          facebookObjectId: 'fb_obj_4',
          mediaAssetId: 'm1',
        },
        // 5. Normal comment failure -> COMMENT_PENDING
        {
          id: 'p5',
          workspaceId: 'w1',
          status: 'COMMENT_FAILED',
          failureResolution: 'NONE',
          revision: 2,
          facebookObjectId: 'fb_obj_5',
          facebookCommentId: null,
          firstComment: 'Hola',
          lastErrorCode: 'META_TRANSIENT',
        },
        // 6. Ambiguous comment write -> skipped COMMENT_AMBIGUOUS_WRITE
        {
          id: 'p6',
          workspaceId: 'w1',
          status: 'COMMENT_FAILED',
          failureResolution: 'NONE',
          revision: 2,
          facebookObjectId: 'fb_obj_6',
          facebookCommentId: null,
          firstComment: 'Hola',
          lastErrorCode: 'COMMENT_AMBIGUOUS_WRITE',
        },
      ];

      const db = {
        scheduledPost: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'p1',
            workspaceId: 'w1',
            publicationGroupId: 'grp-1',
          }),
          findMany: vi.fn().mockResolvedValue(postsInGroup),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        mediaAsset: {
          findUnique: vi.fn().mockImplementation(({ where }) => {
            if (where.id === 'm1') return Promise.resolve({ status: 'VALIDATED' });
            if (where.id === 'm2') return Promise.resolve({ status: 'PROCESSING' });
            if (where.id === 'm3') return Promise.resolve({ status: 'FAILED' });
            return Promise.resolve(null);
          }),
        },
        outboxEvent: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({ id: 'out-1' }),
        },
        auditEvent: {
          create: vi.fn().mockResolvedValue({}),
        },
        $transaction: vi.fn().mockImplementation(async (cb) => {
          if (typeof cb === 'function') return cb(db);
          return Promise.all(cb);
        }),
      };

      const outbox = { notifyRelay: vi.fn() };
      const service = new PostsService(db as never, {} as never, {} as never, outbox as never);

      const result = await service.retryAll('u1', 'w1', 'p1');

      expect(result.totalFailed).toBe(6);
      expect(result.retriedPublish).toBe(1); // p1
      expect(result.waitingForMedia).toBe(1); // p2
      expect(result.retriedComments).toBe(1); // p5
      expect(result.skipped).toEqual([
        { postId: 'p3', reason: 'MEDIA_PROCESSING_FAILED' },
        { postId: 'p4', reason: 'FACEBOOK_OBJECT_ALREADY_EXISTS' },
        { postId: 'p6', reason: 'COMMENT_AMBIGUOUS_WRITE' },
      ]);
      expect(outbox.notifyRelay).toHaveBeenCalledTimes(1);
    });
  });

  describe('ignoreAll bulk operation (Phase 48, 49)', () => {
    it('sets failureResolution to IGNORED and increments revision without modifying publication status', async () => {
      const postsInGroup = [
        {
          id: 'p1',
          workspaceId: 'w1',
          status: 'PUBLISH_FAILED',
          failureResolution: 'NONE',
          revision: 1,
          mediaAssetId: 'm1',
        },
        {
          id: 'p2',
          workspaceId: 'w1',
          status: 'COMMENT_FAILED',
          failureResolution: 'NONE',
          revision: 2,
          mediaAssetId: 'm1',
        },
      ];

      const db = {
        scheduledPost: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'p1',
            workspaceId: 'w1',
            publicationGroupId: 'grp-1',
          }),
          findMany: vi.fn().mockResolvedValue(postsInGroup),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        mediaAsset: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'm1',
            type: 'VIDEO',
            storageKey: 'key',
            posts: [
              { id: 'p1', status: 'PUBLISH_FAILED', failureResolution: 'IGNORED' },
              { id: 'p2', status: 'COMMENT_FAILED', failureResolution: 'IGNORED' },
            ],
          }),
          update: vi.fn().mockResolvedValue({}),
        },
        auditEvent: {
          create: vi.fn().mockResolvedValue({}),
        },
        $transaction: vi.fn().mockImplementation(async (cb) => {
          if (typeof cb === 'function') return cb(db);
          return Promise.all(cb);
        }),
      };

      const storage = { delete: vi.fn().mockResolvedValue({}) };
      const scheduling = { cancel: vi.fn().mockResolvedValue(undefined) };
      const service = new PostsService(
        db as never,
        scheduling as never,
        storage as never,
        {} as never,
      );

      const result = await service.ignoreAll('u1', 'w1', 'p1');

      expect(result.ok).toBe(true);
      expect(result.ignoredCount).toBe(2);

      expect(db.scheduledPost.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            failureResolution: 'IGNORED',
            revision: { increment: 1 },
          }),
        }),
      );
      // Scheduled jobs cancelled for old revisions
      expect(scheduling.cancel).toHaveBeenCalledWith('p1', 1);
      expect(scheduling.cancel).toHaveBeenCalledWith('p2', 2);
    });
  });
});
