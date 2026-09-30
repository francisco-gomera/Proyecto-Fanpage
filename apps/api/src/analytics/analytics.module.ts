import { Module } from '@nestjs/common';
import { PrismaModule } from '../common/prisma.module';
import { MetaModule } from '../meta/meta.module';
import { CryptoModule } from '../crypto/crypto.module';
import { AnalyticsService } from './analytics.service';
import { AnalyticsCollector } from './analytics.collector';
import { AnalyticsController } from './analytics.controller';

@Module({
  imports: [PrismaModule, MetaModule, CryptoModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService, AnalyticsCollector],
  exports: [AnalyticsService, AnalyticsCollector],
})
export class AnalyticsModule {}
