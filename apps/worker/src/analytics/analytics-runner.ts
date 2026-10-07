import { StructuredLogger } from '@fanpage/logger';
import { canAnalyzePage } from '@fanpage/contracts';
import { PrismaClient } from '@fanpage/database';
import { AnalyticsCollector } from './analytics-collector';
import type { PageAnalyticsSyncResult } from './analytics-types';

const logger = new StructuredLogger({ context: 'AnalyticsRunner' });

export class AnalyticsRunner {
  private isRunning = false;
  private isStopped = false;
  private pollTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private currentRunId: string | null = null;

  constructor(
    private readonly db: PrismaClient,
    private readonly collector: AnalyticsCollector,
  ) {}

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.isStopped = false;
    logger.info('AnalyticsRunner started, polling for PENDING runs');
    void this.scheduleNextPoll(100);
  }

  stop() {
    this.isRunning = false;
    this.isStopped = true;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    logger.info('AnalyticsRunner stopped');
  }

  private scheduleNextPoll(delayMs?: number) {
    if (!this.isRunning) return;
    const interval = delayMs ?? Number(process.env.ANALYTICS_RUNNER_POLL_MS || 5000);
    this.pollTimer = setTimeout(() => {
      void this.cycle().finally(() => {
        this.scheduleNextPoll();
      });
    }, interval);
  }

  async cycle() {
    try {
      await this.recoverStaleRuns();
      await this.processNextPendingRun();
    } catch (err: any) {
      logger.error('Error during AnalyticsRunner cycle', err);
    }
  }

  async recoverStaleRuns() {
    const staleThresholdMs = Number(process.env.ANALYTICS_RUN_STALE_MS || 900000);
    const staleBefore = new Date(Date.now() - staleThresholdMs);

    const staleRuns = await this.db.analyticsSyncRun.findMany({
      where: {
        status: 'RUNNING',
        OR: [
          { heartbeatAt: { lt: staleBefore } },
          { heartbeatAt: null, startedAt: { lt: staleBefore } },
        ],
      },
    });

    for (const run of staleRuns) {
      if (run.attemptCount < 2) {
        await this.db.analyticsSyncRun.updateMany({
          where: { id: run.id, status: 'RUNNING' },
          data: {
            status: 'PENDING',
            heartbeatAt: null,
          },
        });
        logger.warn('Recovered stale analytics run back to PENDING', {
          event: 'analytics_run_recovered_stale',
          runId: run.id,
          attemptCount: run.attemptCount,
          nextAction: 'RETRY',
        });
      } else {
        await this.db.analyticsSyncRun.updateMany({
          where: { id: run.id, status: 'RUNNING' },
          data: {
            status: 'FAILED',
            completedAt: new Date(),
            errorSummary: { error: 'ANALYTICS_RUN_STALE' },
          },
        });
        logger.error('Marked stale analytics run as FAILED after max attempts', undefined, {
          event: 'analytics_run_recovered_stale',
          runId: run.id,
          attemptCount: run.attemptCount,
          nextAction: 'ABORT',
        });
      }
    }
  }

  private async processNextPendingRun() {
    const candidate = await this.db.analyticsSyncRun.findFirst({
      where: { status: 'PENDING' },
      orderBy: { requestedAt: 'asc' },
    });

    if (!candidate) return;

    // Atomic CAS claim
    const now = new Date();
    const updated = await this.db.analyticsSyncRun.updateMany({
      where: { id: candidate.id, status: 'PENDING' },
      data: {
        status: 'RUNNING',
        startedAt: now,
        heartbeatAt: now,
        attemptCount: { increment: 1 },
      },
    });

    if (updated.count !== 1) {
      // Claimed by another instance
      return;
    }

    this.currentRunId = candidate.id;
    const runStart = Date.now();
    logger.info(`Claimed analytics run ${candidate.id}`, {
      event: 'analytics_run_claimed',
      runId: candidate.id,
      workspaceId: candidate.workspaceId,
      trigger: candidate.trigger,
    });

    // Start background heartbeat while processing
    const heartbeatIntervalMs = Number(process.env.ANALYTICS_RUN_HEARTBEAT_MS || 60000);
    this.heartbeatTimer = setInterval(
      () => {
        if (this.currentRunId) {
          this.db.analyticsSyncRun
            .update({
              where: { id: this.currentRunId },
              data: { heartbeatAt: new Date() },
            })
            .catch((err) => {
              logger.warn('Failed to update analytics run heartbeat', {
                runId: this.currentRunId,
                error: err?.message,
              });
            });
        }
      },
      Math.floor(heartbeatIntervalMs / 2),
    );

    try {
      // Load eligible pages strictly within workspace
      const allPages = await this.db.facebookPage.findMany({
        where: {
          workspaceId: candidate.workspaceId,
          selectionStatus: 'SELECTED',
          accessStatus: 'ACTIVE',
          ...(candidate.requestedPageId ? { id: candidate.requestedPageId } : {}),
        },
        select: {
          id: true,
          facebookPageId: true,
          pageTokenCiphertext: true,
          pageTokenIv: true,
          pageTokenAuthTag: true,
          encryptionKeyVersion: true,
          analyticsBackfilledAt: true,
          grantedTasks: true,
        },
      });

      const pages = allPages.filter((p) => canAnalyzePage(p.grantedTasks));
      const pagesTotal = pages.length;

      await this.db.analyticsSyncRun.update({
        where: { id: candidate.id },
        data: { pagesTotal },
      });

      const concurrency = Number(process.env.ANALYTICS_SYNC_CONCURRENCY || 2);
      let pagesProcessed = 0;
      let pagesSucceeded = 0;
      let pagesPartial = 0;
      let pagesFailed = 0;
      let followersSucceeded = 0;
      let postsSucceeded = 0;
      let viewsSucceeded = 0;
      const errorsByPage: Record<string, string> = {};

      for (let i = 0; i < pages.length; i += concurrency) {
        if (this.isStopped) break;

        const batch = pages.slice(i, i + concurrency);
        const results = await Promise.all(
          batch.map(async (page): Promise<PageAnalyticsSyncResult> => {
            logger.info(`Starting sync for Page ${page.id}`, {
              event: 'analytics_page_sync_started',
              runId: candidate.id,
              pageId: page.id,
              facebookPageId: page.facebookPageId,
            });

            try {
              const res = await this.collector.syncPage(page);
              if (res.outcome === 'SUCCEEDED') {
                logger.info(`Completed sync for Page ${page.id}`, {
                  event: 'analytics_page_sync_completed',
                  runId: candidate.id,
                  pageId: page.id,
                });
              } else if (res.outcome === 'PARTIAL') {
                logger.warn(`Partial sync for Page ${page.id}`, {
                  event: 'analytics_page_sync_partial',
                  runId: candidate.id,
                  pageId: page.id,
                  followers: res.followers,
                  posts: res.posts,
                  views: res.views,
                });
              } else {
                logger.error(`Failed sync for Page ${page.id}`, undefined, {
                  event: 'analytics_page_sync_failed',
                  runId: candidate.id,
                  pageId: page.id,
                  error: res.error,
                });
              }
              return res;
            } catch (err: any) {
              const msg = err?.userMessage || err?.message || 'Page sync failed';
              logger.error(`Exception during sync for Page ${page.id}`, err, {
                event: 'analytics_page_sync_failed',
                runId: candidate.id,
                pageId: page.id,
              });
              return {
                pageId: page.id,
                facebookPageId: page.facebookPageId,
                followers: 'FAILED',
                posts: 'FAILED',
                views: 'FAILED',
                outcome: 'FAILED',
                error: msg,
              };
            }
          }),
        );

        for (const res of results) {
          pagesProcessed++;
          if (res.followers === 'SUCCEEDED') followersSucceeded++;
          if (res.posts === 'SUCCEEDED') postsSucceeded++;
          if (res.views === 'SUCCEEDED') viewsSucceeded++;

          if (res.outcome === 'SUCCEEDED') pagesSucceeded++;
          else if (res.outcome === 'PARTIAL') pagesPartial++;
          else {
            pagesFailed++;
            if (res.error) errorsByPage[res.pageId] = res.error;
          }
        }

        // Persist incremental progress to DB
        await this.db.analyticsSyncRun.update({
          where: { id: candidate.id },
          data: {
            pagesProcessed,
            pagesSucceeded,
            pagesPartial,
            pagesFailed,
            followersSucceeded,
            postsSucceeded,
            viewsSucceeded,
            heartbeatAt: new Date(),
          },
        });
      }

      // Determine final run status
      let finalStatus: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' = 'FAILED';
      if (pagesTotal === 0) {
        finalStatus = 'SUCCEEDED';
      } else if (pagesSucceeded === pagesTotal) {
        finalStatus = 'SUCCEEDED';
      } else if (pagesSucceeded > 0 || pagesPartial > 0) {
        finalStatus = 'PARTIAL';
      }

      await this.db.analyticsSyncRun.update({
        where: { id: candidate.id },
        data: {
          status: finalStatus,
          completedAt: new Date(),
          heartbeatAt: new Date(),
          errorSummary: Object.keys(errorsByPage).length > 0 ? errorsByPage : undefined,
        },
      });

      logger.info(`Analytics run ${candidate.id} finished with status ${finalStatus}`, {
        event: 'analytics_run_completed',
        runId: candidate.id,
        workspaceId: candidate.workspaceId,
        status: finalStatus,
        pagesTotal,
        pagesProcessed,
        pagesSucceeded,
        pagesPartial,
        pagesFailed,
        durationMs: Date.now() - runStart,
      });
    } catch (runError: any) {
      logger.error(`Critical error in analytics run ${candidate.id}`, runError, {
        runId: candidate.id,
      });
      await this.db.analyticsSyncRun.update({
        where: { id: candidate.id },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorSummary: { criticalError: runError?.message || 'Unknown runner error' },
        },
      });
    } finally {
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      this.currentRunId = null;
    }
  }
}
