import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { logger } from '@fanpage/logger';
import { canAnalyzePage } from '@fanpage/contracts';
import { PrismaService } from '../common/prisma.service';
import { MetaGraphClient } from '../meta/meta-graph.client';
import { TokenVaultService } from '../crypto/token-vault.service';

export interface AnalyticsSyncReport {
  pagesAttempted: number;
  pagesSucceeded: number;
  pagesFailed: number;
  durationMs: number;
}

@Injectable()
export class AnalyticsCollector implements OnModuleInit, OnModuleDestroy {
  private isRunning = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(MetaGraphClient) private readonly meta: MetaGraphClient,
    @Inject(TokenVaultService) private readonly vault: TokenVaultService,
  ) {}

  onModuleInit() {
    const intervalMs = Number(process.env.ANALYTICS_SYNC_INTERVAL_MS || 21600000); // 6 hours default
    const enableBackgroundSync = process.env.ENABLE_ANALYTICS_COLLECTOR === 'true';

    if (enableBackgroundSync) {
      logger.info(`Starting background AnalyticsCollector timer every ${intervalMs}ms`, {
        context: 'AnalyticsCollector',
      });
      this.timer = setInterval(() => {
        this.syncAll().catch((err) => {
          logger.error('Background AnalyticsCollector error', err, {
            context: 'AnalyticsCollector',
          });
        });
      }, intervalMs);
    }
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async syncAll(concurrency = 2): Promise<AnalyticsSyncReport> {
    if (this.isRunning) {
      logger.warn('Analytics collector sync is already running. Skipping cycle.', {
        context: 'AnalyticsCollector',
      });
      return {
        pagesAttempted: 0,
        pagesSucceeded: 0,
        pagesFailed: 0,
        durationMs: 0,
      };
    }

    this.isRunning = true;
    const startedAt = Date.now();
    let pagesAttempted = 0;
    let pagesSucceeded = 0;
    let pagesFailed = 0;

    try {
      const pages = await this.prisma.facebookPage.findMany({
        where: {
          selectionStatus: 'SELECTED',
          accessStatus: 'ACTIVE',
        },
      });

      const eligiblePages = pages.filter((page) => canAnalyzePage(page.grantedTasks));
      pagesAttempted = eligiblePages.length;

      // Process in batches of size `concurrency`
      for (let i = 0; i < eligiblePages.length; i += concurrency) {
        const batch = eligiblePages.slice(i, i + concurrency);
        await Promise.all(
          batch.map(async (page) => {
            try {
              await this.syncPage(page);
              pagesSucceeded++;
            } catch (pageError: any) {
              pagesFailed++;
              logger.error(`Analytics sync failed for Page ${page.id}`, pageError, {
                context: 'AnalyticsCollector',
                pageId: page.id,
                facebookPageId: page.facebookPageId,
              });
            }
          }),
        );
      }
    } finally {
      this.isRunning = false;
    }

    const durationMs = Date.now() - startedAt;
    const report: AnalyticsSyncReport = {
      pagesAttempted,
      pagesSucceeded,
      pagesFailed,
      durationMs,
    };

    logger.info('analytics_sync_completed', {
      context: 'AnalyticsCollector',
      ...report,
    });

    return report;
  }

  async syncPage(page: {
    id: string;
    facebookPageId: string;
    pageTokenCiphertext: string;
    pageTokenIv: string;
    pageTokenAuthTag: string;
    encryptionKeyVersion: number;
    grantedTasks: string[];
  }): Promise<void> {
    if (!canAnalyzePage(page.grantedTasks)) {
      return;
    }

    const decryptedToken = this.vault.decrypt({
      ciphertext: page.pageTokenCiphertext,
      iv: page.pageTokenIv,
      authTag: page.pageTokenAuthTag,
      keyVersion: page.encryptionKeyVersion,
    });

    const now = new Date();
    const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const since90Days = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

    // 1. Sync Followers Profile
    const profile = await this.meta.getPageAnalyticsProfile(page.facebookPageId, decryptedToken);
    if (profile.followersCount !== null) {
      await this.prisma.facebookPageAnalyticsDaily.upsert({
        where: {
          facebookPageId_metricDate: {
            facebookPageId: page.id,
            metricDate: todayUtc,
          },
        },
        update: {
          followersCount: profile.followersCount,
          collectedAt: new Date(),
        },
        create: {
          facebookPageId: page.id,
          metricDate: todayUtc,
          followersCount: profile.followersCount,
          collectedAt: new Date(),
        },
      });
    }

    // 2. Sync Published Post Metrics (Last 90 Days)
    const postMetrics = await this.meta.listPublishedPostMetrics({
      pageId: page.facebookPageId,
      pageToken: decryptedToken,
      since: since90Days,
      until: now,
    });

    for (const post of postMetrics) {
      await this.prisma.facebookPageContentMetric.upsert({
        where: {
          facebookPageId_providerPostId: {
            facebookPageId: page.id,
            providerPostId: post.providerPostId,
          },
        },
        update: {
          likeCount: post.likeCount,
          commentCount: post.commentCount,
          lastSeenAt: new Date(),
          lastSyncedAt: new Date(),
        },
        create: {
          facebookPageId: page.id,
          providerPostId: post.providerPostId,
          providerCreatedAt: post.createdAt,
          likeCount: post.likeCount,
          commentCount: post.commentCount,
          lastSeenAt: new Date(),
          lastSyncedAt: new Date(),
        },
      });
    }

    // 3. Sync Daily Page Views (Last 90 Days)
    try {
      const dailyViews = await this.meta.getDailyPageViews({
        pageId: page.facebookPageId,
        pageToken: decryptedToken,
        since: since90Days,
        until: now,
      });

      for (const view of dailyViews) {
        await this.prisma.facebookPageAnalyticsDaily.upsert({
          where: {
            facebookPageId_metricDate: {
              facebookPageId: page.id,
              metricDate: view.date,
            },
          },
          update: {
            viewsCount: view.views,
            collectedAt: new Date(),
          },
          create: {
            facebookPageId: page.id,
            metricDate: view.date,
            viewsCount: view.views,
            collectedAt: new Date(),
          },
        });
      }
    } catch (viewsError: any) {
      logger.warn(`Could not sync daily views for page ${page.id}`, {
        context: 'AnalyticsCollector',
        pageId: page.id,
        category: viewsError?.category,
      });
    }

    // 4. Update page lastSyncedAt
    await this.prisma.facebookPage.update({
      where: { id: page.id },
      data: { lastSyncedAt: new Date() },
    });
  }
}
