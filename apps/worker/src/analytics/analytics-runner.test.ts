import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AnalyticsRunner } from './analytics-runner';

describe('AnalyticsRunner', () => {
  let runner: AnalyticsRunner;
  let dbMock: any;
  let collectorMock: any;

  beforeEach(() => {
    dbMock = {
      analyticsSyncRun: {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn(),
        updateMany: vi.fn(),
        update: vi.fn().mockResolvedValue({}),
      },
      facebookPage: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };

    collectorMock = {
      syncPage: vi.fn(),
    };

    runner = new AnalyticsRunner(dbMock, collectorMock);
  });

  describe('CAS claim', () => {
    it('skips run if CAS claim fails (count === 0)', async () => {
      dbMock.analyticsSyncRun.findFirst.mockResolvedValueOnce({
        id: 'run-1',
        status: 'PENDING',
        workspaceId: 'ws-1',
      });
      // Another worker claimed it first
      dbMock.analyticsSyncRun.updateMany.mockResolvedValueOnce({ count: 0 });

      await runner.cycle();

      expect(collectorMock.syncPage).not.toHaveBeenCalled();
      expect(dbMock.facebookPage.findMany).not.toHaveBeenCalled();
    });

    it('claims PENDING run and processes workspace pages', async () => {
      dbMock.analyticsSyncRun.findFirst.mockResolvedValueOnce({
        id: 'run-1',
        status: 'PENDING',
        workspaceId: 'ws-1',
        trigger: 'MANUAL',
      });
      // CAS succeeds
      dbMock.analyticsSyncRun.updateMany.mockResolvedValueOnce({ count: 1 });

      dbMock.facebookPage.findMany.mockResolvedValueOnce([
        {
          id: 'page-1',
          facebookPageId: 'fb-1',
          pageTokenCiphertext: 'cipher',
          pageTokenIv: 'iv',
          pageTokenAuthTag: 'tag',
          encryptionKeyVersion: 1,
          analyticsBackfilledAt: null,
          grantedTasks: ['ANALYZE'],
        },
      ]);

      collectorMock.syncPage.mockResolvedValueOnce({
        pageId: 'page-1',
        facebookPageId: 'fb-1',
        followers: 'SUCCEEDED',
        posts: 'SUCCEEDED',
        views: 'SUCCEEDED',
        outcome: 'SUCCEEDED',
      });

      await runner.cycle();

      // Check workspace isolation: queried with workspaceId: 'ws-1'
      expect(dbMock.facebookPage.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ workspaceId: 'ws-1' }),
        }),
      );

      expect(collectorMock.syncPage).toHaveBeenCalledTimes(1);

      // Final run update should mark SUCCEEDED
      expect(dbMock.analyticsSyncRun.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'run-1' },
          data: expect.objectContaining({
            status: 'SUCCEEDED',
          }),
        }),
      );
    });

    it('marks run as PARTIAL if a page has partial outcome', async () => {
      dbMock.analyticsSyncRun.findFirst.mockResolvedValueOnce({
        id: 'run-2',
        status: 'PENDING',
        workspaceId: 'ws-1',
        trigger: 'MANUAL',
      });
      dbMock.analyticsSyncRun.updateMany.mockResolvedValueOnce({ count: 1 });

      dbMock.facebookPage.findMany.mockResolvedValueOnce([
        {
          id: 'page-1',
          facebookPageId: 'fb-1',
          pageTokenCiphertext: 'cipher',
          pageTokenIv: 'iv',
          pageTokenAuthTag: 'tag',
          encryptionKeyVersion: 1,
          analyticsBackfilledAt: null,
          grantedTasks: ['ANALYZE'],
        },
      ]);

      collectorMock.syncPage.mockResolvedValueOnce({
        pageId: 'page-1',
        facebookPageId: 'fb-1',
        followers: 'SUCCEEDED',
        posts: 'SUCCEEDED',
        views: 'FAILED',
        outcome: 'PARTIAL',
      });

      await runner.cycle();

      expect(dbMock.analyticsSyncRun.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'run-2' },
          data: expect.objectContaining({
            status: 'PARTIAL',
          }),
        }),
      );
    });
  });

  describe('stale recovery', () => {
    it('resets stale run to PENDING if attemptCount < 2', async () => {
      dbMock.analyticsSyncRun.findMany.mockResolvedValueOnce([
        {
          id: 'stale-1',
          status: 'RUNNING',
          attemptCount: 1,
          heartbeatAt: new Date(Date.now() - 1000000),
        },
      ]);

      await runner.recoverStaleRuns();

      expect(dbMock.analyticsSyncRun.updateMany).toHaveBeenCalledWith({
        where: { id: 'stale-1', status: 'RUNNING' },
        data: { status: 'PENDING', heartbeatAt: null },
      });
    });

    it('marks stale run as FAILED if attemptCount >= 2', async () => {
      dbMock.analyticsSyncRun.findMany.mockResolvedValueOnce([
        {
          id: 'stale-2',
          status: 'RUNNING',
          attemptCount: 2,
          heartbeatAt: new Date(Date.now() - 1000000),
        },
      ]);

      await runner.recoverStaleRuns();

      expect(dbMock.analyticsSyncRun.updateMany).toHaveBeenCalledWith({
        where: { id: 'stale-2', status: 'RUNNING' },
        data: expect.objectContaining({
          status: 'FAILED',
          errorSummary: { error: 'ANALYTICS_RUN_STALE' },
        }),
      });
    });
  });
});
