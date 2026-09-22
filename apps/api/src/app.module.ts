import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module';
import { PrismaModule } from './common/prisma.module';
import { CryptoModule } from './crypto/crypto.module';
import { FacebookPagesModule } from './facebook-pages/facebook-pages.module';
import { HealthController } from './health/health.controller';
import { MediaModule } from './media/media.module';
import { MetaModule } from './meta/meta.module';
import { PostsModule } from './posts/posts.module';
import { SchedulingModule } from './scheduling/scheduling.module';
import { StorageModule } from './storage/storage.module';

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }]), PrismaModule, CryptoModule, MetaModule, SchedulingModule, StorageModule, AuthModule, FacebookPagesModule, MediaModule, PostsModule],
  controllers: [HealthController],
})
export class AppModule {}
