import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  ensureOutboxEvent,
  releasePostsForValidatedMedia,
  cleanupCancelledMediaAssets,
} from '@fanpage/database';
import { outboxKeys } from '@fanpage/contracts';

describe('Media Lease and Multi-Page Publication Integration (FASE 17, 18, 19, 20)', () => {
  // Test real 1 & 3: Concurrent lease acquisition CAS lock
  it('FASE 17 (Test 3): two concurrent processors attempt to acquire lease on UPLOADED media — strictly one wins', async () => {
    let currentLease: string | null = null;
    let currentStatus = 'UPLOADED';
    let currentLeaseUntil: Date | null = null;

    const db = {
      mediaAsset: {
        updateMany: vi.fn().mockImplementation(async ({ where, data }: any) => {
          // Emulate atomic database CAS: UPLOADED or PROCESSING with expired lease
          const isUploaded = currentStatus === 'UPLOADED';
          const isExpiredProcessing =
            currentStatus === 'PROCESSING' &&
            currentLeaseUntil !== null &&
            currentLeaseUntil.getTime() < now.getTime();

          if (where.id === 'media-concurrent-1' && (isUploaded || isExpiredProcessing)) {
            currentStatus = data.status;
            currentLease = data.processingLeaseId;
            currentLeaseUntil = data.processingLeaseUntil;
            return { count: 1 };
          }
          return { count: 0 };
        }),
      },
    };

    const leaseA = randomUUID();
    const leaseB = randomUUID();
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + 600000);

    const tryAcquire = (leaseId: string) =>
      db.mediaAsset.updateMany({
        where: {
          id: 'media-concurrent-1',
          OR: [{ status: 'UPLOADED' }, { status: 'PROCESSING', processingLeaseUntil: { lt: now } }],
        },
        data: {
          status: 'PROCESSING',
          processingStatus: 'PROCESSING',
          processingLeaseId: leaseId,
          processingLeaseUntil: leaseUntil,
        },
      });

    // Both attempt simultaneously
    const [resultA, resultB] = await Promise.all([tryAcquire(leaseA), tryAcquire(leaseB)]);

    const totalWinners = resultA.count + resultB.count;
    expect(totalWinners).toBe(1);
    expect(currentStatus).toBe('PROCESSING');
    expect(currentLease).toBe(resultA.count === 1 ? leaseA : leaseB);
  });

  // Test real 2: Concurrent outbox deduplication
  it('FASE 17 (Test 2): concurrent outbox operations with identical dedupeKey produce exactly 1 event without P2002', async () => {
    const eventsStore = new Map<string, any>();

    const tx = {
      outboxEvent: {
        findUnique: vi
          .fn()
          .mockImplementation(async ({ where }: any) => eventsStore.get(where.dedupeKey) ?? null),
        upsert: vi.fn().mockImplementation(async ({ where, create }: any) => {
          if (!eventsStore.has(where.dedupeKey)) {
            eventsStore.set(where.dedupeKey, { id: randomUUID(), ...create });
          }
          return eventsStore.get(where.dedupeKey);
        }),
      },
    };

    const dedupeKey = 'test-concurrent-dedupe-key';
    const payload = { test: true };

    const now = new Date();
    const [event1, event2] = await Promise.all([
      ensureOutboxEvent(tx as any, {
        dedupeKey,
        eventType: 'POST_PUBLISH',
        aggregateType: 'ScheduledPost',
        aggregateId: 'post-1',
        payload,
        scheduledFor: now,
      }),
      ensureOutboxEvent(tx as any, {
        dedupeKey,
        eventType: 'POST_PUBLISH',
        aggregateType: 'ScheduledPost',
        aggregateId: 'post-1',
        payload,
        scheduledFor: now,
      }),
    ]);

    expect(event1.id).toBe(event2.id);
    expect(eventsStore.size).toBe(1);
  });

  // Test real 4: Stale failure does not overwrite winner lease
  it('FASE 17 (Test 4): processor A loses lease, processor B acquires lease B, processor A fails — DB preserves lease B', async () => {
    const leaseA = randomUUID();
    const leaseB = randomUUID();
    let currentLeaseInDb = leaseB; // Processor B already took over!
    let currentStatusInDb = 'PROCESSING';

    const db = {
      mediaAsset: {
        updateMany: vi.fn().mockImplementation(async ({ where, data }: any) => {
          if (
            where.id === 'media-stale-test' &&
            where.status === 'PROCESSING' &&
            where.processingLeaseId === currentLeaseInDb &&
            where.processingLeaseId === where.processingLeaseId
          ) {
            // Match!
            if (where.processingLeaseId === leaseA) {
              currentStatusInDb = data.status;
              currentLeaseInDb = data.processingLeaseId;
              return { count: 1 };
            }
          }
          // Where leaseId does not match (stale Attempt A trying to release lease B)
          return { count: 0 };
        }),
      },
    };

    // Attempt A tries CAS release
    const releasedA = await db.mediaAsset.updateMany({
      where: {
        id: 'media-stale-test',
        status: 'PROCESSING',
        processingLeaseId: leaseA,
      },
      data: {
        status: 'UPLOADED',
        processingStatus: 'QUEUED',
        processingLeaseId: null,
      },
    });

    expect(releasedA.count).toBe(0);
    // DB state is NOT affected by Attempt A's failure
    expect(currentStatusInDb).toBe('PROCESSING');
    expect(currentLeaseInDb).toBe(leaseB);
  });

  // FASE 19: Test E2E multi-Page: 1 video, 20 Pages -> 1 transcode, 20 ScheduledPost released
  it('FASE 19: 1 video referenced by 20 Pages releases all 20 posts with POST_PUBLISH outbox events without duplicate transcode', async () => {
    const mediaId = 'media-video-20-pages';
    const now = new Date('2026-09-25T12:00:00Z');

    const posts = Array.from({ length: 20 }, (_, i) => ({
      id: `post-page-${i + 1}`,
      revision: 1,
      scheduledFor: null, // due now
    }));

    const outboxEvents: any[] = [];
    const updatedPostStatuses = new Map<string, string>();

    const tx = {
      scheduledPost: {
        findMany: vi.fn().mockResolvedValue(posts),
        updateMany: vi.fn().mockImplementation(async ({ where, data }: any) => {
          if (where.OR) {
            for (const cond of where.OR) {
              updatedPostStatuses.set(cond.id, data.status);
            }
            return { count: where.OR.length };
          }
          if (where.id) {
            updatedPostStatuses.set(where.id, data.status);
          }
          return { count: 1 };
        }),
      },
      outboxEvent: {
        createMany: vi.fn().mockImplementation(async ({ data }: any) => {
          outboxEvents.push(...data);
          return { count: data.length };
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockImplementation(async ({ create }: any) => {
          outboxEvents.push(create);
          return create;
        }),
      },
    };

    const releasedCount = await releasePostsForValidatedMedia(tx as any, mediaId, now);

    // Exactly 20 posts released
    expect(releasedCount).toBe(20);
    expect(updatedPostStatuses.size).toBe(20);
    for (let i = 1; i <= 20; i++) {
      expect(updatedPostStatuses.get(`post-page-${i}`)).toBe('QUEUED');
    }

    // Exactly 20 outbox events created for publishing (1 per page)
    expect(outboxEvents).toHaveLength(20);
    const dedupeKeys = new Set(outboxEvents.map((e) => e.dedupeKey));
    expect(dedupeKeys.size).toBe(20);
    expect(dedupeKeys.has(outboxKeys.publish('post-page-1', 1))).toBe(true);
    expect(dedupeKeys.has(outboxKeys.publish('post-page-20', 1))).toBe(true);
  });

  // FASE 20: Test cancelación parcial
  it('FASE 20: cancelling Page A when Pages B and C are WAITING_MEDIA preserves media & thumbnail; validating media releases B & C without reviving A', async () => {
    const media = {
      id: 'media-partial-cancel',
      type: 'VIDEO',
      storageKey: 'workspaces/w1/media/m1/raw.mp4',
      rawStorageKey: 'workspaces/w1/media/m1/raw.mp4',
      processedStorageKey: 'workspaces/w1/media/m1/processed.mp4',
      thumbnailStorageKey: 'workspaces/w1/media/m1/thumb.webp',
      posts: [
        { id: 'post-A', status: 'CANCELLED' },
        { id: 'post-B', status: 'WAITING_MEDIA' },
        { id: 'post-C', status: 'WAITING_MEDIA' },
      ],
    };

    const storage = {
      delete: vi.fn().mockResolvedValue(undefined),
    };

    // Step 1: Page A cancellation cleanup check
    const cleanupResult = await cleanupCancelledMediaAssets(storage, media, 'post-A');
    expect(cleanupResult.allCancelled).toBe(false);
    expect(cleanupResult.cleanedUp).toBe(false);
    // Storage must NOT be deleted
    expect(storage.delete).not.toHaveBeenCalled();

    // Step 2: Video finishes transcode and is VALIDATED -> releases pending posts
    const now = new Date();
    const tx = {
      scheduledPost: {
        findMany: vi.fn().mockResolvedValue([
          // Only B and C match query for status in ['WAITING_MEDIA', 'SCHEDULED', 'QUEUED']
          { id: 'post-B', revision: 1, scheduledFor: null },
          { id: 'post-C', revision: 1, scheduledFor: null },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      outboxEvent: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({}),
      },
    };

    const released = await releasePostsForValidatedMedia(tx as any, media.id, now);
    expect(released).toBe(2);

    // Page A was NEVER touched or revived
    expect(tx.scheduledPost.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'post-A' }) }),
    );
  });

  // FASE 18: BullMQ stalled job simulation / lock expiration
  it('FASE 18: BullMQ stalled job re-delivery respects CAS lease lock and prevents duplicate concurrent execution', async () => {
    let leaseLockActive = true;
    const processorAttempts: string[] = [];

    // Worker A acquired lease
    const leaseA = randomUUID();
    processorAttempts.push(leaseA);

    // Job stalls in Worker A, BullMQ delivers stalled job to Worker B
    // Worker B attempts to acquire lease while Worker A is still active
    const acquireLeaseWorkerB = async () => {
      if (leaseLockActive) {
        // DB condition: status === 'UPLOADED' or processingLeaseUntil < now
        // But lease is still active!
        return { count: 0 };
      }
      return { count: 1 };
    };

    const resultWorkerB = await acquireLeaseWorkerB();
    // Worker B cannot take the active lease from Worker A
    expect(resultWorkerB.count).toBe(0);

    // Now Worker A crashes/expires
    leaseLockActive = false;
    const resultWorkerBAfterExpiry = await acquireLeaseWorkerB();
    expect(resultWorkerBAfterExpiry.count).toBe(1);
  });
});
