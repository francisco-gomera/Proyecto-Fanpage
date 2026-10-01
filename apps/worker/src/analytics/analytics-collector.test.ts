import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AnalyticsCollector } from './analytics-collector';

vi.mock('@fanpage/database', async () => {
  const actual = await vi.importActual<any>('@fanpage/database');
  return {
    ...actual,
    bulkUpsertDailyViews: vi.fn().mockResolvedValue(1),
    bulkUpsertContentMetrics: vi.fn().mockResolvedValue(1),
  };
});

describe('AnalyticsCollector (Worker)', () => {
  let collector: AnalyticsCollector;
  let dbMock: any;
  let metaMock: any;
  let vaultMock: any;

  beforeEach(() => {
    dbMock = {
      facebookPage: {
        update: vi.fn().mockResolvedValue({}),
      },
    };

    metaMock = {
      getPageAnalyticsProfile: vi.fn(),
      listPublishedPostMetrics: vi.fn(),
      getDailyPageViews: vi.fn(),
    };

    vaultMock = {
      decrypt: vi.fn().mockReturnValue('decrypted_token'),
    };

    collector = new AnalyticsCollector(dbMock, metaMock, vaultMock);
  });

  it('runs initial 90-day backfill when analyticsBackfilledAt is null', async () => {
    const page = {
      id: 'page-1',
      facebookPageId: 'fb-page-1',
      pageTokenCiphertext: 'c',
      pageTokenIv: 'iv',
      pageTokenAuthTag: 'tag',
      encryptionKeyVersion: 1,
      analyticsBackfilledAt: null,
      grantedTasks: ['ANALYZE'],
    };

    metaMock.getPageAnalyticsProfile.mockResolvedValueOnce({
      id: 'fb-page-1',
      followersCount: 12000,
    });
    metaMock.listPublishedPostMetrics.mockResolvedValueOnce([
      {
        providerPostId: 'p-1',
        createdAt: new Date(),
        likeCount: 50,
        commentCount: 10,
      },
    ]);
    metaMock.getDailyPageViews.mockResolvedValueOnce([
      {
        date: new Date(),
        views: 350n,
      },
    ]);

    const result = await collector.syncPage(page);

    expect(result.outcome).toBe('SUCCEEDED');
    expect(result.followers).toBe('SUCCEEDED');
    expect(result.posts).toBe('SUCCEEDED');
    expect(result.views).toBe('SUCCEEDED');

    // listPublishedPostMetrics called with 90 days ago
    const sinceArg: Date = metaMock.listPublishedPostMetrics.mock.calls[0][2];
    const diffDays = Math.round((Date.now() - sinceArg.getTime()) / (24 * 3600 * 1000));
    expect(diffDays).toBeGreaterThanOrEqual(89);

    // Updates both analyticsLastSyncedAt AND analyticsBackfilledAt
    expect(dbMock.facebookPage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'page-1' },
        data: expect.objectContaining({
          analyticsLastSyncedAt: expect.any(Date),
          analyticsBackfilledAt: expect.any(Date),
        }),
      }),
    );
  });

  it('runs 7-day incremental sync when analyticsBackfilledAt is already set', async () => {
    const page = {
      id: 'page-1',
      facebookPageId: 'fb-page-1',
      pageTokenCiphertext: 'c',
      pageTokenIv: 'iv',
      pageTokenAuthTag: 'tag',
      encryptionKeyVersion: 1,
      analyticsBackfilledAt: new Date('2026-09-01'),
      grantedTasks: ['ANALYZE'],
    };

    metaMock.getPageAnalyticsProfile.mockResolvedValueOnce({
      id: 'fb-page-1',
      followersCount: 12000,
    });
    metaMock.listPublishedPostMetrics.mockResolvedValueOnce([]);
    metaMock.getDailyPageViews.mockResolvedValueOnce([]);

    const result = await collector.syncPage(page);

    expect(result.outcome).toBe('SUCCEEDED');

    const sinceArg: Date = metaMock.listPublishedPostMetrics.mock.calls[0][2];
    const diffDays = Math.round((Date.now() - sinceArg.getTime()) / (24 * 3600 * 1000));
    expect(diffDays).toBeLessThanOrEqual(8);

    // Should update analyticsLastSyncedAt but NOT analyticsBackfilledAt
    expect(dbMock.facebookPage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'page-1' },
        data: {
          analyticsLastSyncedAt: expect.any(Date),
        },
      }),
    );
  });

  it('returns PARTIAL when one stage fails and does not throw', async () => {
    const page = {
      id: 'page-1',
      facebookPageId: 'fb-page-1',
      pageTokenCiphertext: 'c',
      pageTokenIv: 'iv',
      pageTokenAuthTag: 'tag',
      encryptionKeyVersion: 1,
      analyticsBackfilledAt: new Date('2026-09-01'),
      grantedTasks: ['ANALYZE'],
    };

    metaMock.getPageAnalyticsProfile.mockResolvedValueOnce({
      id: 'fb-page-1',
      followersCount: 12000,
    });
    metaMock.listPublishedPostMetrics.mockResolvedValueOnce([]);
    metaMock.getDailyPageViews.mockRejectedValueOnce(new Error('Views permission denied'));

    const result = await collector.syncPage(page);

    expect(result.outcome).toBe('PARTIAL');
    expect(result.followers).toBe('SUCCEEDED');
    expect(result.posts).toBe('SUCCEEDED');
    expect(result.views).toBe('FAILED');
    expect(result.error).toContain('Views permission denied');

    // Even on PARTIAL, timestamp is updated
    expect(dbMock.facebookPage.update).toHaveBeenCalled();
  });
});
