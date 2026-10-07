import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  analyticsSyncRequestSchema,
  type AnalyticsSyncStatus,
  type AnalyticsSyncTrigger,
  type AnalyticsSyncStatusDto,
} from '@fanpage/contracts';
import type { AnalyticsSyncRun } from '@fanpage/database';
import { PrismaService } from '../common/prisma.service';

@Injectable()
export class AnalyticsSyncService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async requestSync(params: { userId: string; workspaceId: string; input?: unknown }): Promise<{
    accepted: boolean;
    runId: string;
    status: AnalyticsSyncStatus;
    pagesTotal: number;
  }> {
    const parseResult = analyticsSyncRequestSchema.safeParse(params.input ?? {});
    if (!parseResult.success) {
      throw new BadRequestException({
        code: 'INVALID_SYNC_REQUEST',
        message: parseResult.error.message,
      });
    }

    const pageId = parseResult.data.pageId;

    // Check for existing active run (PENDING or RUNNING) in the same workspace
    const activeRun = await this.prisma.analyticsSyncRun.findFirst({
      where: {
        workspaceId: params.workspaceId,
        status: { in: ['PENDING', 'RUNNING'] },
      },
    });

    if (activeRun) {
      throw new ConflictException({
        code: 'ANALYTICS_SYNC_ALREADY_ACTIVE',
        message: 'Ya existe una sincronización en curso o pendiente para este workspace.',
        activeRunId: activeRun.id,
        status: activeRun.status,
      });
    }

    let pagesTotal = 0;

    if (pageId) {
      const page = await this.prisma.facebookPage.findFirst({
        where: { id: pageId, workspaceId: params.workspaceId },
      });

      if (!page) {
        throw new NotFoundException({
          code: 'PAGE_NOT_FOUND',
          message: 'La página solicitada no existe o no pertenece a este workspace.',
        });
      }
      pagesTotal = 1;
    } else {
      pagesTotal = await this.prisma.facebookPage.count({
        where: {
          workspaceId: params.workspaceId,
          selectionStatus: 'SELECTED',
          accessStatus: 'ACTIVE',
        },
      });
    }

    try {
      const run = await this.prisma.analyticsSyncRun.create({
        data: {
          workspaceId: params.workspaceId,
          requestedByUserId: params.userId,
          requestedPageId: pageId ?? null,
          trigger: 'MANUAL',
          status: 'PENDING',
          pagesTotal,
          pagesProcessed: 0,
          pagesSucceeded: 0,
          pagesPartial: 0,
          pagesFailed: 0,
        },
      });

      return {
        accepted: true,
        runId: run.id,
        status: run.status as AnalyticsSyncStatus,
        pagesTotal,
      };
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictException({
          code: 'ANALYTICS_SYNC_ALREADY_ACTIVE',
          message: 'Ya existe una sincronización activa en este workspace.',
        });
      }
      throw error;
    }
  }

  async getLatestSync(workspaceId: string): Promise<{ run: AnalyticsSyncStatusDto | null }> {
    const latest = await this.prisma.analyticsSyncRun.findFirst({
      where: { workspaceId },
      orderBy: { requestedAt: 'desc' },
    });

    if (!latest) {
      return { run: null };
    }

    return { run: this.mapToDto(latest) };
  }

  async getSyncRun(workspaceId: string, runId: string): Promise<{ run: AnalyticsSyncStatusDto }> {
    const run = await this.prisma.analyticsSyncRun.findFirst({
      where: { id: runId, workspaceId },
    });

    if (!run) {
      throw new NotFoundException({
        code: 'ANALYTICS_RUN_NOT_FOUND',
        message: 'No se encontró la sincronización solicitada.',
      });
    }

    return { run: this.mapToDto(run) };
  }

  private mapToDto(run: AnalyticsSyncRun): AnalyticsSyncStatusDto {
    const total = run.pagesTotal;
    const processed = run.pagesProcessed;
    const percent = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;

    return {
      id: run.id,
      status: run.status as AnalyticsSyncStatus,
      trigger: run.trigger as AnalyticsSyncTrigger,
      requestedPageId: run.requestedPageId,
      progress: {
        total,
        processed,
        succeeded: run.pagesSucceeded,
        partial: run.pagesPartial,
        failed: run.pagesFailed,
        percent,
      },
      counts: {
        followersSucceeded: run.followersSucceeded,
        postsSucceeded: run.postsSucceeded,
        viewsSucceeded: run.viewsSucceeded,
      },
      errorSummary: run.errorSummary,
      requestedAt: run.requestedAt.toISOString(),
      startedAt: run.startedAt ? run.startedAt.toISOString() : null,
      completedAt: run.completedAt ? run.completedAt.toISOString() : null,
      heartbeatAt: run.heartbeatAt ? run.heartbeatAt.toISOString() : null,
    };
  }
}
