import { describe, it, expect, vi } from 'vitest';
import { bulkUpsertDailyViews, bulkUpsertContentMetrics } from './analytics';

describe('analytics bulk helpers', () => {
  it('bulkUpsertDailyViews returns 0 when items array is empty', async () => {
    const mockDb = { $executeRaw: vi.fn() } as any;
    const count = await bulkUpsertDailyViews(mockDb, []);
    expect(count).toBe(0);
    expect(mockDb.$executeRaw).not.toHaveBeenCalled();
  });

  it('bulkUpsertDailyViews batches items and executes raw SQL', async () => {
    const mockDb = {
      $executeRaw: vi.fn().mockResolvedValue(2),
    } as any;

    const items = [
      {
        facebookPageId: 'page_1',
        metricDate: new Date('2026-09-01'),
        viewsCount: 150n,
        followersCount: 5000,
      },
      {
        facebookPageId: 'page_1',
        metricDate: new Date('2026-09-02'),
        viewsCount: 200n,
        followersCount: null,
      },
    ];

    const result = await bulkUpsertDailyViews(mockDb, items);
    expect(result).toBe(2);
    expect(mockDb.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('bulkUpsertContentMetrics returns 0 when empty', async () => {
    const mockDb = { $executeRaw: vi.fn() } as any;
    const count = await bulkUpsertContentMetrics(mockDb, []);
    expect(count).toBe(0);
  });

  it('bulkUpsertContentMetrics chunks large datasets into batches', async () => {
    const mockDb = {
      $executeRaw: vi.fn().mockResolvedValue(2),
    } as any;

    const items = Array.from({ length: 5 }, (_, i) => ({
      facebookPageId: 'page_1',
      providerPostId: `post_${i}`,
      providerCreatedAt: new Date(),
      likeCount: i * 10,
      commentCount: i * 2,
      lastSeenAt: new Date(),
      lastSyncedAt: new Date(),
    }));

    // batch size 2 -> 3 batches
    const result = await bulkUpsertContentMetrics(mockDb, items, 2);
    expect(result).toBe(6); // 3 batches * 2
    expect(mockDb.$executeRaw).toHaveBeenCalledTimes(3);
  });
});
