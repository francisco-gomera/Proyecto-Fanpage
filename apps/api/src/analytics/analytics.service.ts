import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  analyticsQuerySchema,
  resolveAnalyticsAvailability,
  type AnalyticsDashboardDto,
  type AnalyticsDailyViewDto,
  type AnalyticsPageSummaryDto,
} from '@fanpage/contracts';
import { PrismaService } from '../common/prisma.service';

function safeBigIntToNumber(val: bigint | null | undefined): number {
  if (val === null || val === undefined) return 0;
  if (val > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  if (val < BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER;
  return Number(val);
}

@Injectable()
export class AnalyticsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async getDashboard(
    workspaceId: string,
    rawQuery: { days?: number | string; pageId?: string } = {},
  ): Promise<AnalyticsDashboardDto> {
    const query = analyticsQuerySchema.parse(rawQuery);
    const days = query.days;
    const now = new Date();

    // Normalized UTC boundaries
    const endDate = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999),
    );
    const startDate = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1, 0, 0, 0, 0),
    );

    // Fetch pages with their connected FacebookAccount for scopes
    const pages = await this.prisma.facebookPage.findMany({
      where: {
        workspaceId,
        ...(query.pageId ? { id: query.pageId } : { selectionStatus: 'SELECTED' }),
      },
      include: {
        metaConnection: {
          select: {
            grantedScopes: true,
            status: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });

    if (query.pageId && pages.length === 0) {
      throw new NotFoundException({
        code: 'PAGE_NOT_OWNED',
        message: 'Page not found in this workspace.',
      });
    }

    const pageIds = pages.map((p) => p.id);

    // Empty dashboard if no pages selected
    if (pageIds.length === 0) {
      return this.buildEmptyDashboard(days, startDate, endDate, now);
    }

    // 1. Fetch daily analytics records in range
    const dailyRecords = await this.prisma.facebookPageAnalyticsDaily.findMany({
      where: {
        facebookPageId: { in: pageIds },
        metricDate: { gte: startDate, lte: endDate },
      },
      orderBy: { metricDate: 'asc' },
    });

    // 2. Fetch latest follower snapshots and latest collection times
    const allRecentDaily = await this.prisma.facebookPageAnalyticsDaily.findMany({
      where: {
        facebookPageId: { in: pageIds },
        followersCount: { not: null },
      },
      orderBy: { metricDate: 'desc' },
    });

    const latestFollowersMap = new Map<string, number>();
    for (const record of allRecentDaily) {
      if (!latestFollowersMap.has(record.facebookPageId) && record.followersCount !== null) {
        latestFollowersMap.set(record.facebookPageId, record.followersCount);
      }
    }

    const latestCollectedAtMap = new Map<string, Date>();
    const latestCollectedRecords = await this.prisma.facebookPageAnalyticsDaily.findMany({
      where: { facebookPageId: { in: pageIds } },
      orderBy: { collectedAt: 'desc' },
    });
    for (const record of latestCollectedRecords) {
      if (!latestCollectedAtMap.has(record.facebookPageId)) {
        latestCollectedAtMap.set(record.facebookPageId, record.collectedAt);
      }
    }

    // 3. Fetch content metrics (published posts in range)
    const contentMetrics = await this.prisma.facebookPageContentMetric.findMany({
      where: {
        facebookPageId: { in: pageIds },
        providerCreatedAt: { gte: startDate, lte: endDate },
      },
    });

    // Aggregate content metrics by page
    const contentByPage = new Map<
      string,
      { count: number; likes: number; comments: number }
    >();
    for (const item of contentMetrics) {
      const current = contentByPage.get(item.facebookPageId) ?? { count: 0, likes: 0, comments: 0 };
      current.count += 1;
      current.likes += item.likeCount;
      current.comments += item.commentCount;
      contentByPage.set(item.facebookPageId, current);
    }

    // Aggregate views by page and by date
    const viewsByPage = new Map<string, number>();
    const dailyViewsMap = new Map<string, number>();

    // Pre-fill daily timeline with 0s for every day in range
    const cursorDate = new Date(startDate);
    while (cursorDate <= endDate) {
      const dateKey = cursorDate.toISOString().split('T')[0]!;
      dailyViewsMap.set(dateKey, 0);
      cursorDate.setUTCDate(cursorDate.getUTCDate() + 1);
    }

    for (const record of dailyRecords) {
      const views = safeBigIntToNumber(record.viewsCount);
      viewsByPage.set(record.facebookPageId, (viewsByPage.get(record.facebookPageId) ?? 0) + views);

      const dateKey = record.metricDate.toISOString().split('T')[0]!;
      if (dailyViewsMap.has(dateKey)) {
        dailyViewsMap.set(dateKey, (dailyViewsMap.get(dateKey) ?? 0) + views);
      }
    }

    // Track fresh and stale pages for freshness summary
    let freshPages = 0;
    let stalePages = 0;
    const oneDayAgo = now.getTime() - 24 * 60 * 60 * 1000;

    // Build page summaries
    const pageSummaries: AnalyticsPageSummaryDto[] = pages.map((page) => {
      const grantedScopes = page.metaConnection?.grantedScopes ?? ['read_insights'];
      const availability = resolveAnalyticsAvailability({
        accessStatus: page.accessStatus,
        grantedTasks: page.grantedTasks,
        grantedScopes,
      });
      const isAvailable = availability === 'AVAILABLE';

      const followers = latestFollowersMap.get(page.id) ?? null;
      const content = contentByPage.get(page.id) ?? { count: 0, likes: 0, comments: 0 };
      const views = viewsByPage.get(page.id) ?? 0;
      const lastCollected =
        page.analyticsLastSyncedAt ??
        latestCollectedAtMap.get(page.id) ??
        page.lastSyncedAt ??
        null;

      if (isAvailable) {
        if (lastCollected && lastCollected.getTime() >= oneDayAgo) {
          freshPages++;
        } else {
          stalePages++;
        }
      }

      return {
        id: page.id,
        facebookPageId: page.facebookPageId,
        name: page.name,
        pictureUrl: page.pictureUrl,
        analyticsAvailable: isAvailable,
        analyticsAvailability: availability,
        followersCurrent: followers,
        publications: content.count,
        likes: content.likes,
        comments: content.comments,
        views,
        lastCollectedAt: lastCollected ? lastCollected.toISOString() : null,
        analyticsLastSyncedAt: page.analyticsLastSyncedAt
          ? page.analyticsLastSyncedAt.toISOString()
          : null,
      };
    });

    // Compute totals
    let totalFollowers = 0;
    let hasAnyFollowerData = false;
    for (const page of pageSummaries) {
      if (page.followersCurrent !== null) {
        totalFollowers += page.followersCurrent;
        hasAnyFollowerData = true;
      }
    }

    const totalPublications = pageSummaries.reduce((sum, p) => sum + p.publications, 0);
    const totalLikes = pageSummaries.reduce((sum, p) => sum + p.likes, 0);
    const totalComments = pageSummaries.reduce((sum, p) => sum + p.comments, 0);
    const totalViews = pageSummaries.reduce((sum, p) => sum + p.views, 0);

    const viewsDaily: AnalyticsDailyViewDto[] = Array.from(dailyViewsMap.entries())
      .map(([date, views]) => ({ date, views }))
      .sort((a, b) => a.date.localeCompare(b.date));

    // Freshness check: latest collected across pages
    let maxCollectedAt: Date | null = null;
    for (const page of pages) {
      const pageSync = page.analyticsLastSyncedAt ?? latestCollectedAtMap.get(page.id);
      if (pageSync && (!maxCollectedAt || pageSync > maxCollectedAt)) {
        maxCollectedAt = pageSync;
      }
    }

    const stale =
      stalePages > 0 || !maxCollectedAt || maxCollectedAt.getTime() < oneDayAgo;

    return {
      range: {
        days: days as 7 | 28 | 90,
        from: startDate.toISOString().split('T')[0]!,
        to: endDate.toISOString().split('T')[0]!,
      },
      generatedAt: now.toISOString(),
      freshness: {
        lastCollectedAt: maxCollectedAt ? maxCollectedAt.toISOString() : null,
        stale,
        freshPages,
        stalePages,
      },
      totals: {
        followersCurrent: hasAnyFollowerData ? totalFollowers : 0,
        publications: totalPublications,
        likes: totalLikes,
        comments: totalComments,
        views: totalViews,
      },
      viewsDaily,
      pages: pageSummaries,
    };
  }

  private buildEmptyDashboard(
    days: 7 | 28 | 90,
    startDate: Date,
    endDate: Date,
    now: Date,
  ): AnalyticsDashboardDto {
    const viewsDaily: AnalyticsDailyViewDto[] = [];
    const cursorDate = new Date(startDate);
    while (cursorDate <= endDate) {
      viewsDaily.push({
        date: cursorDate.toISOString().split('T')[0]!,
        views: 0,
      });
      cursorDate.setUTCDate(cursorDate.getUTCDate() + 1);
    }

    return {
      range: {
        days,
        from: startDate.toISOString().split('T')[0]!,
        to: endDate.toISOString().split('T')[0]!,
      },
      generatedAt: now.toISOString(),
      freshness: {
        lastCollectedAt: null,
        stale: true,
        freshPages: 0,
        stalePages: 0,
      },
      totals: {
        followersCurrent: 0,
        publications: 0,
        likes: 0,
        comments: 0,
        views: 0,
      },
      viewsDaily,
      pages: [],
    };
  }
}
