import { describe, expect, it, vi, beforeEach } from 'vitest';
import { OutboxRelay } from './outbox-relay';

describe('Transactional Outbox Relay (Fase 5)', () => {
  let db: any;
  let publishingQueue: any;
  let mediaQueue: any;
  let redis: any;
  let relay: OutboxRelay;

  beforeEach(() => {
    db = {
      $transaction: vi.fn().mockImplementation((fn) => fn(db)),
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValue([]),
      outboxEvent: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({}),
      },
    };

    publishingQueue = {
      getJob: vi.fn().mockResolvedValue(null),
      add: vi.fn().mockResolvedValue({ id: 'job-1' }),
    };

    mediaQueue = {
      getJob: vi.fn().mockResolvedValue(null),
      add: vi.fn().mockResolvedValue({ id: 'media-job-1' }),
    };

    redis = {
      duplicate: vi.fn().mockReturnValue({
        subscribe: vi.fn().mockResolvedValue(undefined),
        on: vi.fn(),
        unsubscribe: vi.fn().mockResolvedValue(undefined),
        quit: vi.fn().mockResolvedValue(undefined),
      }),
    };

    relay = new OutboxRelay(db, publishingQueue, mediaQueue, redis);
  });

  it('claims pending outbox events using FOR UPDATE SKIP LOCKED and marks them PROCESSING', async () => {
    const mockEvents = [
      {
        id: 'evt-1',
        eventType: 'POST_PUBLISH',
        aggregateType: 'ScheduledPost',
        aggregateId: 'post-100',
        payload: { postId: 'post-100', revision: 1, scheduledFor: null },
        attempts: 0,
        maxAttempts: 5,
        scheduledFor: new Date(),
      },
    ];

    db.$queryRaw.mockResolvedValue(mockEvents);

    const claimed = await relay.claimBatch(10);
    expect(claimed).toEqual(mockEvents);
    expect(db.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['evt-1'] } },
      data: { status: 'PROCESSING' },
    });
  });

  it('dispatches POST_PUBLISH to facebook-publishing queue with deterministic jobId and marks PUBLISHED', async () => {
    const event = {
      id: 'evt-publish-1',
      eventType: 'POST_PUBLISH',
      aggregateType: 'ScheduledPost',
      aggregateId: 'p1',
      payload: { postId: 'p1', revision: 2, scheduledFor: '2026-09-23T12:00:00.000Z' },
      attempts: 0,
      maxAttempts: 5,
      scheduledFor: new Date(),
    };

    db.$queryRaw.mockResolvedValue([event]);

    const count = await relay.processBatch();
    expect(count).toBe(1);

    expect(publishingQueue.add).toHaveBeenCalledWith(
      'publish-media',
      { version: 1, postId: 'p1', revision: 2 },
      expect.objectContaining({
        jobId: 'publish-p1-2',
        priority: 1,
      }),
    );

    expect(db.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-publish-1' },
      data: expect.objectContaining({
        status: 'PUBLISHED',
      }),
    });
  });

  it('dispatches MEDIA_PROCESS to media-processing queue with deterministic jobId', async () => {
    const event = {
      id: 'evt-media-1',
      eventType: 'MEDIA_PROCESS',
      aggregateType: 'MediaAsset',
      aggregateId: 'm1',
      payload: { mediaAssetId: 'm1', workspaceId: 'w1' },
      attempts: 0,
      maxAttempts: 5,
      scheduledFor: new Date(),
    };

    db.$queryRaw.mockResolvedValue([event]);

    const count = await relay.processBatch();
    expect(count).toBe(1);

    expect(mediaQueue.add).toHaveBeenCalledWith(
      'process-media',
      { version: 1, mediaAssetId: 'm1', workspaceId: 'w1' },
      expect.objectContaining({
        jobId: 'media-process-m1',
      }),
    );

    expect(db.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-media-1' },
      data: expect.objectContaining({
        status: 'PUBLISHED',
      }),
    });
  });

  it('applies exponential backoff on dispatch failure and marks FAILED when maxAttempts reached', async () => {
    const event = {
      id: 'evt-fail-1',
      eventType: 'POST_PUBLISH',
      aggregateType: 'ScheduledPost',
      aggregateId: 'p_fail',
      payload: { postId: 'p_fail', revision: 1, scheduledFor: null },
      attempts: 4,
      maxAttempts: 5,
      scheduledFor: new Date(),
    };

    db.$queryRaw.mockResolvedValue([event]);
    publishingQueue.add.mockRejectedValue(new Error('Redis connection timed out'));

    await relay.processBatch();

    expect(db.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-fail-1' },
      data: expect.objectContaining({
        status: 'FAILED',
        attempts: 5,
        lastError: 'Redis connection timed out',
      }),
    });
  });
});
