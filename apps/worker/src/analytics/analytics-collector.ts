import { StructuredLogger } from '@fanpage/logger';
import {
  PrismaClient,
  bulkUpsertDailyViews,
  bulkUpsertContentMetrics,
} from '@fanpage/database';
import { TokenVault } from '@fanpage/security';
import { MetaAnalyticsClient } from './meta-analytics.client';
import type { PageAnalyticsSyncResult, StageOutcome } from './analytics-types';

const logger = new StructuredLogger({ context: 'AnalyticsCollector' });

export type PageToSync = {
  id: string;
  facebookPageId: string;
  pageTokenCiphertext: string;
  pageTokenIv: string;
  pageTokenAuthTag: string;
  encryptionKeyVersion: number;
  analyticsBackfilledAt: Date | null;
  grantedTasks: string[];
};

export class AnalyticsCollector {
  constructor(
    private readonly db: PrismaClient,
    private readonly meta: MetaAnalyticsClient,
    private readonly vault: TokenVault,
  ) {}

  async syncPage(page: PageToSync, signal?: AbortSignal): Promise<PageAnalyticsSyncResult> {
    const pageTimeoutMs = Number(process.env.ANALYTICS_PAGE_TIMEOUT_MS || 120000);
    const timeoutSignal = AbortSignal.timeout(pageTimeoutMs);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    const token = this.vault.decrypt({
      ciphertext: page.pageTokenCiphertext,
      iv: page.pageTokenIv,
      authTag: page.pageTokenAuthTag,
      keyVersion: page.encryptionKeyVersion,
    });

    const isInitialBackfill = page.analyticsBackfilledAt == null;
    const days = isInitialBackfill ? 90 : Number(process.env.ANALYTICS_INCREMENTAL_DAYS || 7);
    const now = new Date();

    const untilDate = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999),
    );
    const sinceDate = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1, 0, 0, 0, 0),
    );
    const todayMidnight = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
    );

    const batchSize = Number(process.env.ANALYTICS_DB_BATCH_SIZE || 500);

    let followersOutcome: StageOutcome = 'FAILED';
    let postsOutcome: StageOutcome = 'FAILED';
    let viewsOutcome: StageOutcome = 'FAILED';
    let errorMessage: string | undefined;

    // Stage 1: Followers
    try {
      const profile = await this.meta.getPageAnalyticsProfile(
        page.facebookPageId,
        token,
        combinedSignal,
      );
      if (profile.followersCount !== null) {
        await bulkUpsertDailyViews(
          this.db,
          [
            {
              facebookPageId: page.id,
              metricDate: todayMidnight,
              followersCount: profile.followersCount,
              collectedAt: now,
            },
          ],
          batchSize,
        );
      }
      followersOutcome = 'SUCCEEDED';
    } catch (err: any) {
      errorMessage = err?.userMessage || err?.message || 'Followers sync failed';
      logger.warn(`Followers stage failed for Page ${page.id}`, {
        pageId: page.id,
        error: errorMessage,
      });
    }

    // Stage 2: Posts
    try {
      const posts = await this.meta.listPublishedPostMetrics(
        page.facebookPageId,
        token,
        sinceDate,
        combinedSignal,
      );
      const contentItems = posts.map((p) => ({
        facebookPageId: page.id,
        providerPostId: p.providerPostId,
        providerCreatedAt: p.createdAt,
        likeCount: p.likeCount,
        commentCount: p.commentCount,
        lastSeenAt: now,
        lastSyncedAt: now,
      }));

      await bulkUpsertContentMetrics(this.db, contentItems, batchSize);
      postsOutcome = 'SUCCEEDED';
    } catch (err: any) {
      const msg = err?.userMessage || err?.message || 'Posts sync failed';
      errorMessage = errorMessage ? `${errorMessage}; ${msg}` : msg;
      logger.warn(`Posts stage failed for Page ${page.id}`, {
        pageId: page.id,
        error: msg,
      });
    }

    // Stage 3: Views
    try {
      const views = await this.meta.getDailyPageViews(
        page.facebookPageId,
        token,
        sinceDate,
        untilDate,
        combinedSignal,
      );
      const viewItems = views.map((v) => ({
        facebookPageId: page.id,
        metricDate: v.date,
        viewsCount: v.views,
        collectedAt: now,
      }));

      await bulkUpsertDailyViews(this.db, viewItems, batchSize);
      viewsOutcome = 'SUCCEEDED';
    } catch (err: any) {
      const msg = err?.userMessage || err?.message || 'Views sync failed';
      errorMessage = errorMessage ? `${errorMessage}; ${msg}` : msg;
      logger.warn(`Views stage failed for Page ${page.id}`, {
        pageId: page.id,
        error: msg,
      });
    }

    // Outcome determination
    let outcome: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' = 'FAILED';
    if (
      followersOutcome === 'SUCCEEDED' &&
      postsOutcome === 'SUCCEEDED' &&
      viewsOutcome === 'SUCCEEDED'
    ) {
      outcome = 'SUCCEEDED';
    } else if (
      followersOutcome === 'SUCCEEDED' ||
      postsOutcome === 'SUCCEEDED' ||
      viewsOutcome === 'SUCCEEDED'
    ) {
      outcome = 'PARTIAL';
    }

    // Update Page timestamps if not totally failed
    if (outcome !== 'FAILED') {
      await this.db.facebookPage.update({
        where: { id: page.id },
        data: {
          analyticsLastSyncedAt: now,
          ...(isInitialBackfill ? { analyticsBackfilledAt: now } : {}),
        },
      });
    }

    return {
      pageId: page.id,
      facebookPageId: page.facebookPageId,
      followers: followersOutcome,
      posts: postsOutcome,
      views: viewsOutcome,
      outcome,
      error: errorMessage,
    };
  }
}
