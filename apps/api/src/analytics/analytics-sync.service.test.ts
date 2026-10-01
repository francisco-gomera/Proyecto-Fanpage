import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AnalyticsSyncService } from './analytics-sync.service';
import { ConflictException, NotFoundException } from '@nestjs/common';

describe('AnalyticsSyncService', () => {
  let service: AnalyticsSyncService;
  let prismaMock: any;

  beforeEach(() => {
    prismaMock = {
      analyticsSyncRun: {
        findFirst: vi.fn(),
        create: vi.fn(),
      },
      facebookPage: {
        findFirst: vi.fn(),
        count: vi.fn(),
      },
    };
    service = new AnalyticsSyncService(prismaMock);
  });

  describe('requestSync', () => {
    it('creates PENDING run and returns 202 Accepted structure in workspace', async () => {
      prismaMock.analyticsSyncRun.findFirst.mockResolvedValueOnce(null); // no active run
      prismaMock.facebookPage.count.mockResolvedValueOnce(5); // 5 eligible pages
      prismaMock.analyticsSyncRun.create.mockResolvedValueOnce({
        id: 'run-123',
        status: 'PENDING',
        workspaceId: 'ws-1',
        pagesTotal: 5,
      });

      const res = await service.requestSync({
        userId: 'user-1',
        workspaceId: 'ws-1',
      });

      expect(res).toEqual({
        accepted: true,
        runId: 'run-123',
        status: 'PENDING',
        pagesTotal: 5,
      });

      expect(prismaMock.analyticsSyncRun.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          workspaceId: 'ws-1',
          requestedByUserId: 'user-1',
          trigger: 'MANUAL',
          status: 'PENDING',
          pagesTotal: 5,
        }),
      });
    });

    it('rejects with ConflictException (409) if an active run already exists', async () => {
      prismaMock.analyticsSyncRun.findFirst.mockResolvedValueOnce({
        id: 'run-active',
        status: 'RUNNING',
      });

      await expect(
        service.requestSync({
          userId: 'user-1',
          workspaceId: 'ws-1',
        }),
      ).rejects.toThrow(ConflictException);

      expect(prismaMock.analyticsSyncRun.create).not.toHaveBeenCalled();
    });

    it('rejects with ConflictException (409) if Prisma raises P2002 unique constraint', async () => {
      prismaMock.analyticsSyncRun.findFirst.mockResolvedValueOnce(null);
      prismaMock.facebookPage.count.mockResolvedValueOnce(3);
      prismaMock.analyticsSyncRun.create.mockRejectedValueOnce({ code: 'P2002' });

      await expect(
        service.requestSync({
          userId: 'user-1',
          workspaceId: 'ws-1',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects with NotFoundException if requested pageId does not belong to workspace', async () => {
      prismaMock.analyticsSyncRun.findFirst.mockResolvedValueOnce(null);
      prismaMock.facebookPage.findFirst.mockResolvedValueOnce(null); // not found

      await expect(
        service.requestSync({
          userId: 'user-1',
          workspaceId: 'ws-1',
          input: { pageId: 'alien-page' },
        }),
      ).rejects.toThrow(NotFoundException);

      expect(prismaMock.analyticsSyncRun.create).not.toHaveBeenCalled();
    });

    it('creates single page PENDING run when valid pageId is provided', async () => {
      prismaMock.analyticsSyncRun.findFirst.mockResolvedValueOnce(null);
      prismaMock.facebookPage.findFirst.mockResolvedValueOnce({
        id: 'page-1',
        workspaceId: 'ws-1',
      });
      prismaMock.analyticsSyncRun.create.mockResolvedValueOnce({
        id: 'run-single',
        status: 'PENDING',
        workspaceId: 'ws-1',
        pagesTotal: 1,
      });

      const res = await service.requestSync({
        userId: 'user-1',
        workspaceId: 'ws-1',
        input: { pageId: 'page-1' },
      });

      expect(res.pagesTotal).toBe(1);
      expect(prismaMock.analyticsSyncRun.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          requestedPageId: 'page-1',
          pagesTotal: 1,
        }),
      });
    });
  });

  describe('getLatestSync & getSyncRun', () => {
    it('getLatestSync returns null if no runs exist', async () => {
      prismaMock.analyticsSyncRun.findFirst.mockResolvedValueOnce(null);

      const res = await service.getLatestSync('ws-1');
      expect(res).toEqual({ run: null });
    });

    it('getLatestSync returns mapped DTO with progress and percent', async () => {
      prismaMock.analyticsSyncRun.findFirst.mockResolvedValueOnce({
        id: 'run-1',
        status: 'RUNNING',
        trigger: 'MANUAL',
        requestedPageId: null,
        pagesTotal: 10,
        pagesProcessed: 5,
        pagesSucceeded: 4,
        pagesPartial: 1,
        pagesFailed: 0,
        followersSucceeded: 5,
        postsSucceeded: 4,
        viewsSucceeded: 4,
        errorSummary: null,
        requestedAt: new Date('2026-09-30T10:00:00Z'),
        startedAt: new Date('2026-09-30T10:00:05Z'),
        completedAt: null,
        heartbeatAt: new Date('2026-09-30T10:01:00Z'),
      });

      const res = await service.getLatestSync('ws-1');
      expect(res.run).not.toBeNull();
      expect(res.run?.progress.percent).toBe(50);
      expect(res.run?.progress.succeeded).toBe(4);
      expect(res.run?.progress.partial).toBe(1);
    });

    it('getSyncRun throws NotFoundException if run not found or cross-workspace', async () => {
      prismaMock.analyticsSyncRun.findFirst.mockResolvedValueOnce(null);

      await expect(service.getSyncRun('ws-1', 'run-non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
