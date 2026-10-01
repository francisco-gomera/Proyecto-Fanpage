import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthRequest } from '../common/auth.guard';
import { AnalyticsService } from './analytics.service';
import { AnalyticsSyncService } from './analytics-sync.service';

@UseGuards(AuthGuard)
@Controller('analytics')
export class AnalyticsController {
  constructor(
    @Inject(AnalyticsService) private readonly analytics: AnalyticsService,
    @Inject(AnalyticsSyncService) private readonly syncService: AnalyticsSyncService,
  ) {}

  @Get()
  getDashboard(
    @Req() req: AuthRequest,
    @Query('days') days?: string,
    @Query('pageId') pageId?: string,
  ) {
    return this.analytics.getDashboard(req.auth.workspaceId, {
      days: days ? Number(days) : undefined,
      pageId,
    });
  }

  @Post('sync')
  @HttpCode(HttpStatus.ACCEPTED)
  async triggerSync(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.syncService.requestSync({
      userId: req.auth.userId,
      workspaceId: req.auth.workspaceId,
      input: body,
    });
  }

  @Get('sync/latest')
  async getLatestSync(@Req() req: AuthRequest) {
    return this.syncService.getLatestSync(req.auth.workspaceId);
  }

  @Get('sync/:runId')
  async getSyncRun(@Req() req: AuthRequest, @Param('runId') runId: string) {
    return this.syncService.getSyncRun(req.auth.workspaceId, runId);
  }
}
