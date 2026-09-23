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
  };
  const scheduling = {
    assertRetryAvailable: vi.fn().mockResolvedValue(undefined),
    enqueueComment: vi.fn().mockResolvedValue(undefined),
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
  const service = new PostsService(db as never, scheduling as never, {} as never);
  vi.spyOn(service, 'get').mockResolvedValue(post as never);
  return { service, db, scheduling };
}

describe('safe manual retries', () => {
  it('uses a new revision for the comment without reuploading the video', async () => {
    const { service, db, scheduling } = setup();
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
    expect(scheduling.enqueueComment).toHaveBeenCalledWith('p1', 4);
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
    const { service, db, scheduling } = setup();
    db.scheduledPost.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const results = await Promise.allSettled([
      service.retryComment('u1', 'w1', 'p1'),
      service.retryComment('u1', 'w1', 'p1'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(scheduling.enqueueComment).toHaveBeenCalledTimes(1);
  });

  it('restores a retryable state if the queue cannot accept the comment', async () => {
    const { service, db, scheduling } = setup();
    scheduling.enqueueComment.mockRejectedValue(new Error('Redis unavailable'));
    await expect(service.retryComment('u1', 'w1', 'p1')).rejects.toThrow('Redis unavailable');
    expect(db.scheduledPost.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'p1', revision: 4, status: 'COMMENT_PENDING' },
      data: {
        status: 'COMMENT_FAILED',
        lastErrorCode: 'QUEUE_ERROR',
        lastErrorMessage: 'No se pudo encolar el comentario.',
      },
    });
  });
});
