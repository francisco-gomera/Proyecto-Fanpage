import {
  Controller,
  Get,
  Inject,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthRequest } from '../common/auth.guard';
import { AnalyticsService } from './analytics.service';
import { AnalyticsCollector } from './analytics.collector';

@UseGuards(AuthGuard)
@Controller('analytics')
export class AnalyticsController {
  constructor(
    @Inject(AnalyticsService) private readonly analytics: AnalyticsService,
    @Inject(AnalyticsCollector) private readonly collector: AnalyticsCollector,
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
  async triggerSync(@Req() _req: AuthRequest) {
    const report = await this.collector.syncAll();
    return { ok: true, report };
  }
}
