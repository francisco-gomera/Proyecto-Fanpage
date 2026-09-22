import { Module } from '@nestjs/common';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';
import { AuthGuard } from '../common/auth.guard';
@Module({ controllers: [MediaController], providers: [MediaService, AuthGuard] })
export class MediaModule {}
