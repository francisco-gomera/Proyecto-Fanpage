import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthRequest } from '../common/auth.guard';
import { CommentsService } from './comments.service';

@UseGuards(AuthGuard)
@Controller('comments')
export class CommentsController {
  constructor(@Inject(CommentsService) private readonly comments: CommentsService) {}

  @Get('posts')
  listPosts(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.comments.listPosts(req.auth.workspaceId, query);
  }

  @Get()
  listComments(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.comments.listComments(req.auth.workspaceId, query);
  }

  @Post(':commentId/replies')
  reply(@Req() req: AuthRequest, @Param('commentId') commentId: string, @Body() body: unknown) {
    return this.comments.reply(req.auth.workspaceId, commentId, body);
  }

  @Post(':commentId/hidden')
  setHidden(@Req() req: AuthRequest, @Param('commentId') commentId: string, @Body() body: unknown) {
    return this.comments.setHidden(req.auth.workspaceId, commentId, body);
  }

  @Delete(':commentId')
  remove(@Req() req: AuthRequest, @Param('commentId') commentId: string, @Query() query: unknown) {
    return this.comments.deleteComment(req.auth.workspaceId, commentId, query);
  }
}
