import { Module } from '@nestjs/common';
import {
  FacebookConnectionController,
  FacebookPagesController,
  MetaConnectionController,
  OnboardingController,
} from './facebook-pages.controller';
import { FacebookPagesService } from './facebook-pages.service';
import { AuthGuard } from '../common/auth.guard';
@Module({
  controllers: [
    FacebookPagesController,
    OnboardingController,
    MetaConnectionController,
    FacebookConnectionController,
  ],
  providers: [FacebookPagesService, AuthGuard],
  exports: [FacebookPagesService],
})
export class FacebookPagesModule {}
