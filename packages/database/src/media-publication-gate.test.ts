import { describe, it, expect, vi } from 'vitest';
import {
  ensureOutboxEvent,
  releasePostsForValidatedMedia,
  releasePostsForValidatedMediaBulk,
  lockMedia,
} from './media-publication-gate';
import { Prisma } from '@prisma/client';

describe('media-publication-gate', () => {
  describe('lockMedia', () => {
    it('executes select for update query', async () => {
      const mockQueryRaw = vi
        .fn()
        .mockResolvedValue([{ id: 'media-1', workspaceId: 'ws-1', status: 'VALIDATED' }]);
      const tx = { $queryRaw: mockQueryRaw } as unknown as Prisma.TransactionClient;

      const result = await lockMedia(tx, 'media-1', 'ws-1');
      expect(result).toEqual({ id: 'media-1', workspaceId: 'ws-1', status: 'VALIDATED' });
      expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    });

    it('returns null if not found', async () => {
      const mockQueryRaw = vi.fn().mockResolvedValue([]);
      const tx = { $queryRaw: mockQueryRaw } as unknown as Prisma.TransactionClient;

      const result = await lockMedia(tx, 'media-missing', 'ws-1');
      expect(result).toBeNull();
    });
  });

  describe('ensureOutboxEvent', () => {
    it('creates a new outbox event if dedupeKey does not exist via upsert', async () => {
      const findUnique = vi.fn().mockResolvedValue(null);
      const upsert = vi.fn().mockResolvedValue({ id: 'outbox-1', dedupeKey: 'k-1' });
      const tx = {
        outboxEvent: { findUnique, upsert },
      } as unknown as Prisma.TransactionClient;

      const result = await ensureOutboxEvent(tx, {
        dedupeKey: 'k-1',
        eventType: 'POST_PUBLISH',
        aggregateType: 'ScheduledPost',
        aggregateId: 'post-1',
        payload: { postId: 'post-1', revision: 1, scheduledFor: null },
        scheduledFor: new Date(),
      });

      expect(result).toEqual({ id: 'outbox-1', dedupeKey: 'k-1' });
      expect(upsert).toHaveBeenCalledTimes(1);
    });

    it('returns existing event if already exists and not failed', async () => {
      const existing = { id: 'outbox-existing', dedupeKey: 'k-1', status: 'PENDING' };
      const findUnique = vi.fn().mockResolvedValue(existing);
      const create = vi.fn();
      const tx = {
        outboxEvent: { findUnique, create },
      } as unknown as Prisma.TransactionClient;

      const result = await ensureOutboxEvent(tx, {
        dedupeKey: 'k-1',
        eventType: 'POST_PUBLISH',
        aggregateType: 'ScheduledPost',
        aggregateId: 'post-1',
        payload: { postId: 'post-1', revision: 1, scheduledFor: null },
        scheduledFor: new Date(),
      });

      expect(result).toBe(existing);
      expect(create).not.toHaveBeenCalled();
    });

    it('resets event if existing was failed', async () => {
      const existing = { id: 'outbox-failed', dedupeKey: 'k-1', status: 'FAILED' };
      const findUnique = vi.fn().mockResolvedValue(existing);
      const update = vi.fn().mockResolvedValue({ ...existing, status: 'PENDING' });
      const tx = {
        outboxEvent: { findUnique, update },
      } as unknown as Prisma.TransactionClient;

      const scheduledFor = new Date();
      const result = await ensureOutboxEvent(tx, {
        dedupeKey: 'k-1',
        eventType: 'POST_PUBLISH',
        aggregateType: 'ScheduledPost',
        aggregateId: 'post-1',
        payload: { postId: 'post-1', revision: 1, scheduledFor: null },
        scheduledFor,
      });

      expect(result).toBeDefined();
      expect(update).toHaveBeenCalledWith({
        where: { id: 'outbox-failed' },
        data: expect.objectContaining({
          status: 'PENDING',
          attempts: 0,
          lastError: null,
          scheduledFor,
        }),
      });
    });

    it('handles concurrent race condition safely via atomic upsert without throwing P2002', async () => {
      const findUnique = vi.fn().mockResolvedValue(null);
      const existingFromRace = { id: 'outbox-raced', dedupeKey: 'k-1', status: 'PENDING' };
      const upsert = vi.fn().mockResolvedValue(existingFromRace);

      const tx = {
        outboxEvent: { findUnique, upsert },
      } as unknown as Prisma.TransactionClient;

      const result = await ensureOutboxEvent(tx, {
        dedupeKey: 'k-1',
        eventType: 'POST_PUBLISH',
        aggregateType: 'ScheduledPost',
        aggregateId: 'post-1',
        payload: { postId: 'post-1', revision: 1, scheduledFor: null },
        scheduledFor: new Date(),
      });

      expect(result).toEqual(existingFromRace);
      expect(upsert).toHaveBeenCalledWith({
        where: { dedupeKey: 'k-1' },
        create: expect.objectContaining({ dedupeKey: 'k-1' }),
        update: {},
      });
    });
  });

  describe('releasePostsForValidatedMediaBulk', () => {
    it('Case 1: partitions 2 posts (1 due, 1 future) and releases them in bulk', async () => {
      const now = new Date('2026-09-24T12:00:00Z');
      const posts = [
        { id: 'post-1', revision: 1, scheduledFor: null },
        { id: 'post-2', revision: 2, scheduledFor: new Date('2026-09-24T14:00:00Z') },
      ];

      const findMany = vi.fn().mockResolvedValue(posts);
      const updateManyPosts = vi.fn().mockResolvedValue({ count: 1 });
      const createManyOutbox = vi.fn().mockResolvedValue({ count: 2 });
      const updateManyOutbox = vi.fn().mockResolvedValue({ count: 0 });

      const tx = {
        scheduledPost: { findMany, updateMany: updateManyPosts },
        outboxEvent: { createMany: createManyOutbox, updateMany: updateManyOutbox },
      } as unknown as Prisma.TransactionClient;

      const result = await releasePostsForValidatedMediaBulk(tx, 'media-1', now);

      expect(result).toEqual({
        releasedCount: 2,
        queuedCount: 1,
        scheduledCount: 1,
        outboxCreatedOrRearmedCount: 2,
      });

      expect(findMany).toHaveBeenCalledWith({
        where: {
          mediaAssetId: 'media-1',
          facebookObjectId: null,
          status: { in: ['WAITING_MEDIA', 'SCHEDULED', 'QUEUED'] },
        },
        select: { id: true, revision: true, scheduledFor: true },
      });

      // Bulk update for due now (post-1 -> QUEUED)
      expect(updateManyPosts).toHaveBeenCalledWith({
        where: {
          OR: [{ id: 'post-1', revision: 1 }],
          facebookObjectId: null,
          status: { in: ['WAITING_MEDIA', 'SCHEDULED', 'QUEUED'] },
        },
        data: { status: 'QUEUED', lastErrorCode: null, lastErrorMessage: null },
      });

      // Bulk update for future (post-2 -> SCHEDULED)
      expect(updateManyPosts).toHaveBeenCalledWith({
        where: {
          OR: [{ id: 'post-2', revision: 2 }],
          facebookObjectId: null,
          status: { in: ['WAITING_MEDIA', 'SCHEDULED', 'QUEUED'] },
        },
        data: { status: 'SCHEDULED', lastErrorCode: null, lastErrorMessage: null },
      });

      // Bulk outbox insert
      expect(createManyOutbox).toHaveBeenCalledWith({
        data: expect.arrayContaining([
          expect.objectContaining({
            dedupeKey: 'post-publish:post-1:rev:1',
            aggregateId: 'post-1',
            eventType: 'POST_PUBLISH',
            status: 'PENDING',
          }),
          expect.objectContaining({
            dedupeKey: 'post-publish:post-2:rev:2',
            aggregateId: 'post-2',
            eventType: 'POST_PUBLISH',
            status: 'PENDING',
          }),
        ]),
        skipDuplicates: true,
      });
    });

    it('Case 2: releases 74 posts due in O(1) bulk queries without per-post loops', async () => {
      const now = new Date('2026-09-24T12:00:00Z');
      const posts74 = Array.from({ length: 74 }, (_, i) => ({
        id: `post-${i + 1}`,
        revision: 1,
        scheduledFor: null,
      }));

      const findMany = vi.fn().mockResolvedValue(posts74);
      const updateManyPosts = vi.fn().mockResolvedValue({ count: 74 });
      const createManyOutbox = vi.fn().mockResolvedValue({ count: 74 });
      const updateManyOutbox = vi.fn().mockResolvedValue({ count: 0 });

      const tx = {
        scheduledPost: { findMany, updateMany: updateManyPosts },
        outboxEvent: { createMany: createManyOutbox, updateMany: updateManyOutbox },
      } as unknown as Prisma.TransactionClient;

      const result = await releasePostsForValidatedMediaBulk(tx, 'media-74', now);

      expect(result.releasedCount).toBe(74);
      expect(result.queuedCount).toBe(74);
      expect(result.scheduledCount).toBe(0);

      // Verify O(1) complexity: updateMany called ONCE for all 74 dueNow posts, NOT 74 times!
      expect(updateManyPosts).toHaveBeenCalledTimes(1);
      expect(createManyOutbox).toHaveBeenCalledTimes(1);
      expect(createManyOutbox).toHaveBeenCalledWith({
        data: expect.any(Array),
        skipDuplicates: true,
      });
      const callArgs = createManyOutbox.mock.calls[0];
      expect(callArgs).toBeDefined();
      const passedRows = (callArgs![0] as any).data;
      expect(passedRows).toHaveLength(74);
    });

    it('Case 3: releases 100 posts (50 due now, 50 future) efficiently', async () => {
      const now = new Date('2026-09-24T12:00:00Z');
      const posts100 = Array.from({ length: 100 }, (_, i) => ({
        id: `post-${i + 1}`,
        revision: 1,
        scheduledFor: i < 50 ? null : new Date('2026-09-24T15:00:00Z'),
      }));

      const findMany = vi.fn().mockResolvedValue(posts100);
      const updateManyPosts = vi.fn().mockResolvedValue({ count: 50 });
      const createManyOutbox = vi.fn().mockResolvedValue({ count: 100 });
      const updateManyOutbox = vi.fn().mockResolvedValue({ count: 0 });

      const tx = {
        scheduledPost: { findMany, updateMany: updateManyPosts },
        outboxEvent: { createMany: createManyOutbox, updateMany: updateManyOutbox },
      } as unknown as Prisma.TransactionClient;

      const result = await releasePostsForValidatedMediaBulk(tx, 'media-100', now);

      expect(result.releasedCount).toBe(100);
      expect(result.queuedCount).toBe(50);
      expect(result.scheduledCount).toBe(50);
      expect(updateManyPosts).toHaveBeenCalledTimes(2); // 1 for dueNow batch, 1 for future batch
      expect(createManyOutbox).toHaveBeenCalledTimes(1);
    });

    it('Case 4: scale test with 500 posts executes with O(1) database operations', async () => {
      const now = new Date('2026-09-24T12:00:00Z');
      const posts500 = Array.from({ length: 500 }, (_, i) => ({
        id: `post-${i + 1}`,
        revision: 1,
        scheduledFor: null,
      }));

      const findMany = vi.fn().mockResolvedValue(posts500);
      const updateManyPosts = vi.fn().mockResolvedValue({ count: 500 });
      const createManyOutbox = vi.fn().mockResolvedValue({ count: 500 });
      const updateManyOutbox = vi.fn().mockResolvedValue({ count: 0 });

      const tx = {
        scheduledPost: { findMany, updateMany: updateManyPosts },
        outboxEvent: { createMany: createManyOutbox, updateMany: updateManyOutbox },
      } as unknown as Prisma.TransactionClient;

      const result = await releasePostsForValidatedMediaBulk(tx, 'media-500', now);

      expect(result.releasedCount).toBe(500);
      expect(updateManyPosts).toHaveBeenCalledTimes(1);
      expect(createManyOutbox).toHaveBeenCalledTimes(1);
    });

    it('Case 5: stale revision is excluded by CAS and does not generate outbox', async () => {
      const now = new Date('2026-09-24T12:00:00Z');
      const posts = [
        { id: 'post-valid', revision: 2, scheduledFor: null },
        { id: 'post-stale', revision: 1, scheduledFor: null }, // DB currently has revision 2
      ];

      // updateMany only updated 1 row because post-stale had revision bumped concurrently
      const updateManyPosts = vi.fn().mockResolvedValue({ count: 1 });
      const findManyVerified = vi
        .fn()
        .mockResolvedValue([{ id: 'post-valid', revision: 2, scheduledFor: null }]);
      const createManyOutbox = vi.fn().mockResolvedValue({ count: 1 });
      const updateManyOutbox = vi.fn().mockResolvedValue({ count: 0 });

      const tx = {
        scheduledPost: {
          findMany: vi
            .fn()
            .mockImplementationOnce(() => Promise.resolve(posts))
            .mockImplementationOnce(findManyVerified),
          updateMany: updateManyPosts,
        },
        outboxEvent: { createMany: createManyOutbox, updateMany: updateManyOutbox },
      } as unknown as Prisma.TransactionClient;

      const result = await releasePostsForValidatedMediaBulk(tx, 'media-1', now);

      expect(result.releasedCount).toBe(1);
      expect(createManyOutbox).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            aggregateId: 'post-valid',
            dedupeKey: 'post-publish:post-valid:rev:2',
          }),
        ],
        skipDuplicates: true,
      });
    });

    it('Case 6: uses PostgreSQL $queryRaw with RETURNING when available', async () => {
      const now = new Date('2026-09-24T12:00:00Z');
      const posts = [
        { id: 'p1', revision: 1, scheduledFor: null },
        { id: 'p2', revision: 1, scheduledFor: null },
      ];

      const mockQueryRaw = vi
        .fn()
        .mockImplementationOnce(() =>
          // updatePostsBulk returning rows
          Promise.resolve([
            { id: 'p1', revision: 1, scheduledFor: null },
            { id: 'p2', revision: 1, scheduledFor: null },
          ]),
        )
        .mockImplementationOnce(() =>
          // rearm Outbox raw query returning rows
          Promise.resolve([]),
        );

      const findMany = vi.fn().mockResolvedValue(posts);
      const createManyOutbox = vi.fn().mockResolvedValue({ count: 2 });

      const tx = {
        $queryRaw: mockQueryRaw,
        scheduledPost: { findMany },
        outboxEvent: { createMany: createManyOutbox },
      } as unknown as Prisma.TransactionClient;

      const result = await releasePostsForValidatedMediaBulk(tx, 'media-raw', now);

      expect(result.releasedCount).toBe(2);
      expect(mockQueryRaw).toHaveBeenCalled();
      expect(createManyOutbox).toHaveBeenCalledWith({
        data: expect.any(Array),
        skipDuplicates: true,
      });
    });

    it('Case 7: bulk rearms existing FAILED outbox events', async () => {
      const now = new Date('2026-09-24T12:00:00Z');
      const posts = [{ id: 'post-failed', revision: 1, scheduledFor: null }];

      const findMany = vi.fn().mockResolvedValue(posts);
      const updateManyPosts = vi.fn().mockResolvedValue({ count: 1 });
      const updateManyOutbox = vi.fn().mockResolvedValue({ count: 1 }); // 1 FAILED event rearmed
      const createManyOutbox = vi.fn().mockResolvedValue({ count: 0 }); // skipped because duplicate exists

      const tx = {
        scheduledPost: { findMany, updateMany: updateManyPosts },
        outboxEvent: { createMany: createManyOutbox, updateMany: updateManyOutbox },
      } as unknown as Prisma.TransactionClient;

      const result = await releasePostsForValidatedMediaBulk(tx, 'media-rearm', now);

      expect(result.releasedCount).toBe(1);
      expect(result.outboxCreatedOrRearmedCount).toBe(1);
      expect(updateManyOutbox).toHaveBeenCalledWith({
        where: {
          dedupeKey: { in: ['post-publish:post-failed:rev:1'] },
          status: 'FAILED',
        },
        data: expect.objectContaining({
          status: 'PENDING',
          attempts: 0,
          lastError: null,
          processedAt: null,
        }),
      });
    });

    it('Case 8: releasePostsForValidatedMedia backward compatibility wrapper returns releasedCount', async () => {
      const now = new Date('2026-09-24T12:00:00Z');
      const posts = [{ id: 'p1', revision: 1, scheduledFor: null }];

      const findMany = vi.fn().mockResolvedValue(posts);
      const updateManyPosts = vi.fn().mockResolvedValue({ count: 1 });
      const createManyOutbox = vi.fn().mockResolvedValue({ count: 1 });
      const updateManyOutbox = vi.fn().mockResolvedValue({ count: 0 });

      const tx = {
        scheduledPost: { findMany, updateMany: updateManyPosts },
        outboxEvent: { createMany: createManyOutbox, updateMany: updateManyOutbox },
      } as unknown as Prisma.TransactionClient;

      const releasedCount = await releasePostsForValidatedMedia(tx, 'media-compat', now);
      expect(releasedCount).toBe(1);
    });
  });
});
