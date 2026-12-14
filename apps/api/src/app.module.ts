import { RedisThrottlerStorage } from './common/redis-throttler-storage';
import { OutboxModule } from './outbox/outbox.module';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module';
import { PrismaModule } from './common/prisma.module';
import { CryptoModule } from './crypto/crypto.module';
import { FacebookPagesModule } from './facebook-pages/facebook-pages.module';
import { HealthModule } from './health/health.module';
import { MediaModule } from './media/media.module';
import { MetaModule } from './meta/meta.module';
import { PostsModule } from './posts/posts.module';
import { SchedulingModule } from './scheduling/scheduling.module';
import { StorageModule } from './storage/storage.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { CommentsModule } from './comments/comments.module';

@Module({
  imports: [
    OutboxModule,
    ThrottlerModule.forRootAsync({
      useFactory: () => ({
        throttlers: [{ name: 'default', ttl: 60000, limit: 120 }],
        storage: new RedisThrottlerStorage(),
      }),
    }),
    PrismaModule,
    CryptoModule,
    MetaModule,
    SchedulingModule,
    StorageModule,
    AuthModule,
    FacebookPagesModule,
    MediaModule,
    PostsModule,
    AnalyticsModule,
    CommentsModule,
    HealthModule,
  ],
  controllers: [],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
