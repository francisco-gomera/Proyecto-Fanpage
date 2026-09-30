import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AnalyticsService } from './analytics.service';
import { NotFoundException } from '@nestjs/common';

describe('AnalyticsService', () => {
  let service: AnalyticsService;
  let prismaMock: any;

  beforeEach(() => {
    prismaMock = {
      facebookPage: {
        findMany: vi.fn(),
      },
      facebookPageAnalyticsDaily: {
        findMany: vi.fn(),
      },
      facebookPageContentMetric: {
        findMany: vi.fn(),
      },
    };
    service = new AnalyticsService(prismaMock);
  });

  it('lanza NotFoundException (PAGE_NOT_OWNED) si la pageId no pertenece al workspace', async () => {
    prismaMock.facebookPage.findMany.mockResolvedValueOnce([]);

    await expect(
      service.getDashboard('ws-1', { pageId: 'alien-page' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('devuelve dashboard vacio con timeline en 0 si no hay pages seleccionadas', async () => {
    prismaMock.facebookPage.findMany.mockResolvedValueOnce([]);

    const result = await service.getDashboard('ws-1', { days: 7 });

    expect(result.range.days).toBe(7);
    expect(result.pages).toEqual([]);
    expect(result.totals).toEqual({
      followersCurrent: 0,
      publications: 0,
      likes: 0,
      comments: 0,
      views: 0,
    });
    expect(result.freshness.stale).toBe(true);
    expect(result.viewsDaily).toHaveLength(7);
    expect(result.viewsDaily.every((d) => d.views === 0)).toBe(true);
  });

  it('agrega metricas correctamente para multiples paginas y convierte BigInt de views a Number', async () => {
    const pages = [
      {
        id: 'p-1',
        facebookPageId: 'fb-1',
        name: 'Page Uno',
        pictureUrl: 'https://img.fb/1.png',
        selectionStatus: 'SELECTED',
        accessStatus: 'ACTIVE',
        grantedTasks: ['CREATE_CONTENT', 'ANALYZE'],
        lastSyncedAt: new Date('2026-09-30T10:00:00Z'),
      },
      {
        id: 'p-2',
        facebookPageId: 'fb-2',
        name: 'Page Dos',
        pictureUrl: null,
        selectionStatus: 'SELECTED',
        accessStatus: 'ACTIVE',
        grantedTasks: ['MANAGE'],
        lastSyncedAt: new Date('2026-09-30T09:00:00Z'),
      },
    ];
    prismaMock.facebookPage.findMany.mockResolvedValueOnce(pages);

    const todayStr = new Date().toISOString().split('T')[0];
    const metricDate = new Date(`${todayStr}T00:00:00.000Z`);

    // dailyRecords in range
    prismaMock.facebookPageAnalyticsDaily.findMany
      // 1. in range
      .mockResolvedValueOnce([
        {
          id: 'd-1',
          facebookPageId: 'p-1',
          metricDate,
          viewsCount: 1500n,
          followersCount: 10000,
          collectedAt: new Date('2026-09-30T10:00:00Z'),
        },
        {
          id: 'd-2',
          facebookPageId: 'p-2',
          metricDate,
          viewsCount: 2500n,
          followersCount: 5000,
          collectedAt: new Date('2026-09-30T09:00:00Z'),
        },
      ])
      // 2. all recent followers
      .mockResolvedValueOnce([
        { facebookPageId: 'p-1', followersCount: 10500, metricDate: new Date() },
        { facebookPageId: 'p-2', followersCount: 5200, metricDate: new Date() },
      ])
      // 3. latest collected records
      .mockResolvedValueOnce([
        { facebookPageId: 'p-1', collectedAt: new Date() },
        { facebookPageId: 'p-2', collectedAt: new Date() },
      ]);

    // content metrics in range
    prismaMock.facebookPageContentMetric.findMany.mockResolvedValueOnce([
      {
        id: 'cm-1',
        facebookPageId: 'p-1',
        providerPostId: 'post-1',
        likeCount: 50,
        commentCount: 12,
        providerCreatedAt: new Date(),
      },
      {
        id: 'cm-2',
        facebookPageId: 'p-1',
        providerPostId: 'post-2',
        likeCount: 30,
        commentCount: 5,
        providerCreatedAt: new Date(),
      },
      {
        id: 'cm-3',
        facebookPageId: 'p-2',
        providerPostId: 'post-3',
        likeCount: 10,
        commentCount: 2,
        providerCreatedAt: new Date(),
      },
    ]);

    const result = await service.getDashboard('ws-1', { days: 28 });

    expect(result.range.days).toBe(28);
    expect(result.totals.publications).toBe(3);
    expect(result.totals.likes).toBe(90);
    expect(result.totals.comments).toBe(19);
    expect(result.totals.views).toBe(4000);
    expect(result.totals.followersCurrent).toBe(15700);

    expect(result.pages).toHaveLength(2);
    expect(result.pages[0]).toMatchObject({
      id: 'p-1',
      name: 'Page Uno',
      analyticsAvailable: true,
      followersCurrent: 10500,
      publications: 2,
      likes: 80,
      comments: 17,
      views: 1500,
    });
    expect(result.pages[1]).toMatchObject({
      id: 'p-2',
      name: 'Page Dos',
      analyticsAvailable: true,
      followersCurrent: 5200,
      publications: 1,
      likes: 10,
      comments: 2,
      views: 2500,
    });

    // Check continuous daily views timeline has the sum for today
    const todayDaily = result.viewsDaily.find((d) => d.date === todayStr);
    expect(todayDaily?.views).toBe(4000);
  });
});
