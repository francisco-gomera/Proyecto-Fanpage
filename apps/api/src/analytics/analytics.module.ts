import { Module } from '@nestjs/common';
import { PrismaModule } from '../common/prisma.module';
import { AnalyticsService } from './analytics.service';
import { AnalyticsSyncService } from './analytics-sync.service';
import { AnalyticsController } from './analytics.controller';

@Module({
  imports: [PrismaModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService, AnalyticsSyncService],
  exports: [AnalyticsService, AnalyticsSyncService],
})
export class AnalyticsModule {}
