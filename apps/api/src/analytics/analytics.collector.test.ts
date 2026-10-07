import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AnalyticsCollector } from './analytics.collector';

describe('AnalyticsCollector', () => {
  let collector: AnalyticsCollector;
  let prismaMock: any;
  let metaMock: any;
  let vaultMock: any;

  beforeEach(() => {
    prismaMock = {
      facebookPage: {
        findMany: vi.fn(),
        update: vi.fn().mockResolvedValue({}),
      },
      facebookPageAnalyticsDaily: {
        upsert: vi.fn().mockResolvedValue({}),
      },
      facebookPageContentMetric: {
        upsert: vi.fn().mockResolvedValue({}),
      },
    };

    metaMock = {
      getPageAnalyticsProfile: vi.fn().mockResolvedValue({ id: 'fb-1', followersCount: 1200 }),
      listPublishedPostMetrics: vi.fn().mockResolvedValue([
        {
          providerPostId: 'post-1',
          createdAt: new Date('2026-09-20T10:00:00Z'),
          likeCount: 15,
          commentCount: 3,
        },
      ]),
      getDailyPageViews: vi
        .fn()
        .mockResolvedValue([{ date: new Date('2026-09-21T00:00:00.000Z'), views: 300n }]),
    };

    vaultMock = {
      decrypt: vi.fn().mockReturnValue('decrypted-page-token'),
    };

    collector = new AnalyticsCollector(prismaMock, metaMock, vaultMock);
  });

  it('sincroniza exitosamente una pagina con followers, posts y views', async () => {
    const page = {
      id: 'p-1',
      facebookPageId: 'fb-1',
      pageTokenCiphertext: 'cipher',
      pageTokenIv: 'iv',
      pageTokenAuthTag: 'tag',
      encryptionKeyVersion: 1,
      grantedTasks: ['CREATE_CONTENT', 'ANALYZE'],
      selectionStatus: 'SELECTED',
      accessStatus: 'ACTIVE',
    };

    prismaMock.facebookPage.findMany.mockResolvedValueOnce([page]);

    const report = await collector.syncAll(2);

    expect(report.pagesAttempted).toBe(1);
    expect(report.pagesSucceeded).toBe(1);
    expect(report.pagesFailed).toBe(0);

    expect(vaultMock.decrypt).toHaveBeenCalledWith({
      ciphertext: 'cipher',
      iv: 'iv',
      authTag: 'tag',
      keyVersion: 1,
    });

    expect(metaMock.getPageAnalyticsProfile).toHaveBeenCalledWith('fb-1', 'decrypted-page-token');
    expect(metaMock.listPublishedPostMetrics).toHaveBeenCalled();
    expect(metaMock.getDailyPageViews).toHaveBeenCalled();

    expect(prismaMock.facebookPageAnalyticsDaily.upsert).toHaveBeenCalledTimes(2); // followers snapshot + 1 view
    expect(prismaMock.facebookPageContentMetric.upsert).toHaveBeenCalledTimes(1);
    expect(prismaMock.facebookPage.update).toHaveBeenCalledWith({
      where: { id: 'p-1' },
      data: expect.objectContaining({ lastSyncedAt: expect.any(Date) }),
    });
  });

  it('una pagina que falla no aborta las demas paginas del ciclo', async () => {
    const page1 = {
      id: 'p-1',
      facebookPageId: 'fb-1',
      pageTokenCiphertext: 'c1',
      pageTokenIv: 'i1',
      pageTokenAuthTag: 't1',
      encryptionKeyVersion: 1,
      grantedTasks: ['ANALYZE'],
    };
    const page2 = {
      id: 'p-2',
      facebookPageId: 'fb-2',
      pageTokenCiphertext: 'c2',
      pageTokenIv: 'i2',
      pageTokenAuthTag: 't2',
      encryptionKeyVersion: 1,
      grantedTasks: ['ANALYZE'],
    };

    prismaMock.facebookPage.findMany.mockResolvedValueOnce([page1, page2]);

    // Page 1 throws on getProfile
    metaMock.getPageAnalyticsProfile
      .mockRejectedValueOnce(new Error('Meta Graph rate limited'))
      .mockResolvedValueOnce({ id: 'fb-2', followersCount: 5000 });

    const report = await collector.syncAll(1);

    expect(report.pagesAttempted).toBe(2);
    expect(report.pagesSucceeded).toBe(1);
    expect(report.pagesFailed).toBe(1);
  });

  it('no ejecuta ciclos solapados si ya hay uno en curso', async () => {
    prismaMock.facebookPage.findMany.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve([]), 50)),
    );

    const promise1 = collector.syncAll();
    const promise2 = collector.syncAll();

    const [res1, res2] = await Promise.all([promise1, promise2]);

    expect(res1).toBeDefined();
    expect(res2.pagesAttempted).toBe(0);
    expect(res2.durationMs).toBe(0);
  });
});
