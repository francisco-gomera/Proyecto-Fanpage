import { describe, it, expect, vi } from 'vitest';
import {
  ensureOutboxEvent,
  releasePostsForValidatedMedia,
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

  describe('releasePostsForValidatedMedia', () => {
    it('releases WAITING_MEDIA posts and creates outbox events', async () => {
      const now = new Date('2026-09-24T12:00:00Z');
      const posts = [
        { id: 'post-1', revision: 1, scheduledFor: null },
        { id: 'post-2', revision: 2, scheduledFor: new Date('2026-09-24T14:00:00Z') },
      ];

      const findMany = vi.fn().mockResolvedValue(posts);
      const updateMany = vi.fn().mockResolvedValue({ count: 1 });
      const findUnique = vi.fn().mockResolvedValue(null);
      const create = vi.fn().mockResolvedValue({ id: 'outbox-created' });

      const upsert = vi.fn().mockResolvedValue({ id: 'outbox-created' });
      const tx = {
        scheduledPost: { findMany, updateMany },
        outboxEvent: { findUnique, create, upsert },
      } as unknown as Prisma.TransactionClient;

      await releasePostsForValidatedMedia(tx, 'media-1', now);

      expect(findMany).toHaveBeenCalledWith({
        where: {
          mediaAssetId: 'media-1',
          facebookObjectId: null,
          status: { in: ['WAITING_MEDIA', 'SCHEDULED', 'QUEUED'] },
        },
        select: { id: true, revision: true, scheduledFor: true },
      });

      // Post 1 (due now): status QUEUED
      expect(updateMany).toHaveBeenCalledWith({
        where: {
          id: 'post-1',
          revision: 1,
          facebookObjectId: null,
          status: { in: ['WAITING_MEDIA', 'SCHEDULED', 'QUEUED'] },
        },
        data: { status: 'QUEUED', lastErrorCode: null, lastErrorMessage: null },
      });

      // Post 2 (due in future): status SCHEDULED
      expect(updateMany).toHaveBeenCalledWith({
        where: {
          id: 'post-2',
          revision: 2,
          facebookObjectId: null,
          status: { in: ['WAITING_MEDIA', 'SCHEDULED', 'QUEUED'] },
        },
        data: { status: 'SCHEDULED', lastErrorCode: null, lastErrorMessage: null },
      });

      // Two outbox events created with outboxKeys dedupeKey via upsert
      expect(upsert).toHaveBeenCalledTimes(2);
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { dedupeKey: 'post-publish:post-1:rev:1' },
          create: expect.objectContaining({
            dedupeKey: 'post-publish:post-1:rev:1',
            eventType: 'POST_PUBLISH',
            aggregateId: 'post-1',
          }),
        }),
      );
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { dedupeKey: 'post-publish:post-2:rev:2' },
          create: expect.objectContaining({
            dedupeKey: 'post-publish:post-2:rev:2',
            eventType: 'POST_PUBLISH',
            aggregateId: 'post-2',
          }),
        }),
      );
    });
  });
});
