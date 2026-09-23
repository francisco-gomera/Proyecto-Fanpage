import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { DataDeletionService } from './data-deletion.service';
import { AuthGuard } from '../common/auth.guard';
import { FacebookPagesModule } from '../facebook-pages/facebook-pages.module';

@Module({
  imports: [FacebookPagesModule],
  controllers: [AuthController],
  providers: [AuthService, DataDeletionService, AuthGuard],
  exports: [AuthGuard, AuthService, DataDeletionService],
})
export class AuthModule {}
