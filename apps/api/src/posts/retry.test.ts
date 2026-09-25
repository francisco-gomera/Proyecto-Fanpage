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
});
