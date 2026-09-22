import { Module } from '@nestjs/common';
import { FacebookPagesController, MetaConnectionController } from './facebook-pages.controller';
import { FacebookPagesService } from './facebook-pages.service';
import { AuthGuard } from '../common/auth.guard';
@Module({
  controllers: [FacebookPagesController, MetaConnectionController],
  providers: [FacebookPagesService, AuthGuard],
})
export class FacebookPagesModule {}
