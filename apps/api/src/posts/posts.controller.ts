import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { CreatePostBatchInput, CreatePostInput } from '@fanpage/contracts';
import { AuthGuard, type AuthRequest } from '../common/auth.guard';
import { PostsService } from './posts.service';
@UseGuards(AuthGuard)
@Controller('posts')
export class PostsController {
  constructor(@Inject(PostsService) private readonly posts: PostsService) {}
  @Post() create(@Req() r: AuthRequest, @Body() b: CreatePostInput) {
    return this.posts.create(r.auth.userId, r.auth.workspaceId, b);
  }
  @Post('batch') createBatch(@Req() r: AuthRequest, @Body() b: CreatePostBatchInput) {
    return this.posts.createBatch(r.auth.userId, r.auth.workspaceId, b);
  }
  @Get() list(@Req() r: AuthRequest, @Query() q: unknown) {
    return this.posts.list(r.auth.workspaceId, q);
  }
  @Get('calendar') calendar(@Req() r: AuthRequest, @Query() q: unknown) {
    return this.posts.calendar(r.auth.workspaceId, q);
  }
  @Get('history') history(@Req() r: AuthRequest, @Query() q: unknown) {
    return this.posts.history(r.auth.workspaceId, q);
  }
  @Get('reels-quota') reelsQuota(@Req() r: AuthRequest, @Query() q: unknown) {
    return this.posts.getReelsQuota(r.auth.workspaceId, q);
  }
  @Get(':postId') get(@Req() r: AuthRequest, @Param('postId') id: string) {
    return this.posts.get(r.auth.workspaceId, id);
  }
  @Patch(':postId') update(@Req() r: AuthRequest, @Param('postId') id: string, @Body() b: unknown) {
    return this.posts.update(r.auth.userId, r.auth.workspaceId, id, b);
  }
  @Delete(':postId') remove(@Req() r: AuthRequest, @Param('postId') id: string) {
    return this.posts.remove(r.auth.userId, r.auth.workspaceId, id);
  }
  @Post(':postId/schedule') schedule(
    @Req() r: AuthRequest,
    @Param('postId') id: string,
    @Body() b: { scheduledFor?: string },
  ) {
    return this.posts.schedule(r.auth.userId, r.auth.workspaceId, id, b.scheduledFor);
  }
  @Post(':postId/publish-now') now(@Req() r: AuthRequest, @Param('postId') id: string) {
    return this.posts.publishNow(r.auth.userId, r.auth.workspaceId, id);
  }
  @Post(':postId/ignore') ignore(@Req() r: AuthRequest, @Param('postId') id: string) {
    return this.posts.ignore(r.auth.userId, r.auth.workspaceId, id);
  }
  @Post(':postId/cancel') cancel(
    @Req() r: AuthRequest,
    @Param('postId') id: string,
    @Body() b?: { cancelAll?: boolean },
  ) {
    return this.posts.cancel(r.auth.userId, r.auth.workspaceId, id, b?.cancelAll ?? false);
  }
  @Post(':postId/reschedule') reschedule(
    @Req() r: AuthRequest,
    @Param('postId') id: string,
    @Body() b: { scheduledFor: string },
  ) {
    return this.posts.reschedule(r.auth.userId, r.auth.workspaceId, id, b.scheduledFor);
  }
  @Post(':postId/retry-publish') retryPublish(@Req() r: AuthRequest, @Param('postId') id: string) {
    return this.posts.retryPublish(r.auth.userId, r.auth.workspaceId, id);
  }
  @Post(':postId/retry-comment') retryComment(@Req() r: AuthRequest, @Param('postId') id: string) {
    return this.posts.retryComment(r.auth.userId, r.auth.workspaceId, id);
  }
  @Post(':postId/retry-all') retryAll(@Req() r: AuthRequest, @Param('postId') id: string) {
    return this.posts.retryAll(r.auth.userId, r.auth.workspaceId, id);
  }
  @Post(':postId/ignore-all') ignoreAll(@Req() r: AuthRequest, @Param('postId') id: string) {
    return this.posts.ignoreAll(r.auth.userId, r.auth.workspaceId, id);
  }
}
