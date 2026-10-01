import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PostsService } from './posts.service';

function setup(status = 'QUEUED', revision = 2) {
  const post = {
    id: 'p1',
    workspaceId: 'w1',
    revision,
    status,
    facebookObjectId: null,
    facebookCommentId: null,
    firstComment: null,
    mediaAssetId: 'm1',
    scheduledFor: new Date('2026-10-01T12:00:00Z'),
  };

  const db: any = {
    $transaction: vi.fn().mockImplementation((fn: any) => fn(db)),
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'm1', workspaceId: 'w1', status: 'VALIDATED' }]),
    scheduledPost: {
      findFirst: vi.fn().mockResolvedValue(post),
      findMany: vi.fn().mockResolvedValue([post]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn().mockResolvedValue(0),
    },
    mediaAsset: {
      findFirst: vi.fn().mockResolvedValue({ id: 'm1', status: 'VALIDATED' }),
      findUnique: vi
        .fn()
        .mockResolvedValue({ id: 'm1', type: 'IMAGE', storageKey: 'raw.jpg', posts: [] }),
      update: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    },
    facebookPage: {
      findFirst: vi
        .fn()
        .mockResolvedValue({ id: 'page1', selectionStatus: 'SELECTED', accessStatus: 'ACTIVE' }),
    },
    auditEvent: { create: vi.fn().mockResolvedValue({}) },
    outboxEvent: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'out-1' }),
      update: vi.fn().mockResolvedValue({ id: 'out-1' }),
    },
  };

  const scheduling = {
    assertRetryAvailable: vi.fn().mockResolvedValue(undefined),
    enqueue: vi.fn().mockResolvedValue(undefined),
    enqueueComment: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
  };

  const storage = {
    exists: vi.fn().mockResolvedValue(false),
    presignDownload: vi.fn().mockResolvedValue('https://download.r2'),
    delete: vi.fn().mockResolvedValue(undefined),
  };

  const service = new PostsService(db as never, scheduling as never, storage as never);
  vi.spyOn(service, 'get').mockResolvedValue(post as never);
  return { service, db, scheduling, storage, post };
}

describe('Compare-and-swap and race condition prevention (P0.7)', () => {
  it('prevents cancellation if worker concurrently changes status to PUBLISHING (CAS count === 0)', async () => {
    const { service, db, scheduling } = setup('QUEUED', 2);

    // Simulate CAS failure: worker changed status to PUBLISHING or revision changed
    db.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.cancel('u1', 'w1', 'p1')).rejects.toThrow(ConflictException);

    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'p1',
        workspaceId: 'w1',
        revision: 2,
        status: {
          in: ['DRAFT', 'SCHEDULED', 'QUEUED', 'WAITING_MEDIA', 'PUBLISH_FAILED', 'COMMENT_FAILED'],
        },
        facebookObjectId: null,
      }),
      data: expect.objectContaining({
        status: 'CANCELLED',
        revision: { increment: 1 },
      }),
    });

    // Queue job must NOT be removed on failed CAS
    expect(scheduling.cancel).not.toHaveBeenCalled();
  });

  it('marks post as CANCELLED with timestamp instead of physical delete', async () => {
    const { service, db, scheduling } = setup('SCHEDULED', 2);

    const result = await service.cancel('u1', 'w1', 'p1');

    expect(result.ok).toBe(true);
    expect(result.deleted).toBe(false);
    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'p1',
        revision: 2,
        status: {
          in: ['DRAFT', 'SCHEDULED', 'QUEUED', 'WAITING_MEDIA', 'PUBLISH_FAILED', 'COMMENT_FAILED'],
        },
      }),
      data: expect.objectContaining({
        status: 'CANCELLED',
        revision: { increment: 1 },
        cancelledAt: expect.any(Date),
      }),
    });
    expect(db.scheduledPost.deleteMany).not.toHaveBeenCalled();
    expect(scheduling.cancel).toHaveBeenCalledWith('p1', 2);
  });

  it('prevents reschedule if worker concurrently locks or updates the post', async () => {
    const { service, db, scheduling } = setup('SCHEDULED', 2);
    db.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const futureDate = new Date(Date.now() + 86400000).toISOString();
    await expect(service.schedule('u1', 'w1', 'p1', futureDate)).rejects.toThrow(
      ConflictException,
    );
    expect(scheduling.enqueue).not.toHaveBeenCalled();
  });

  it('prevents publishNow if worker already locked or published the post', async () => {
    const { service, db, scheduling } = setup('SCHEDULED', 2);
    db.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.publishNow('u1', 'w1', 'p1')).rejects.toThrow(ConflictException);
    expect(scheduling.enqueue).not.toHaveBeenCalled();
  });

  it('prevents update if post revision changed concurrently', async () => {
    const { service, db, scheduling } = setup('DRAFT', 2);
    db.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.update('u1', 'w1', 'p1', { message: 'Mensaje nuevo' })).rejects.toThrow(
      ConflictException,
    );
    expect(scheduling.enqueue).not.toHaveBeenCalled();
  });
});
