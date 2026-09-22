import { Module } from '@nestjs/common';
import { PostsController } from './posts.controller';
import { PostsService } from './posts.service';
import { AuthGuard } from '../common/auth.guard';
@Module({ controllers: [PostsController], providers: [PostsService, AuthGuard] })
export class PostsModule {}
