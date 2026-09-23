import { Body, Controller, Delete, Get, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { PresignMediaInput } from '@fanpage/contracts';
import { AuthGuard, type AuthRequest } from '../common/auth.guard';
import { MediaService } from './media.service';
@UseGuards(AuthGuard)
@Controller('media')
export class MediaController {
  constructor(@Inject(MediaService) private readonly media: MediaService) {}
  @Post('presign') presign(@Req() req: AuthRequest, @Body() body: PresignMediaInput) {
    return this.media.presign(req.auth.workspaceId, body);
  }
  @Post(':mediaId/complete') complete(@Req() req: AuthRequest, @Param('mediaId') id: string) {
    return this.media.complete(req.auth.workspaceId, id);
  }
  @Get(':mediaId/url') getUrl(@Req() req: AuthRequest, @Param('mediaId') id: string) {
    return this.media.getUrl(req.auth.workspaceId, id);
  }
  @Get(':mediaId') get(@Req() req: AuthRequest, @Param('mediaId') id: string) {
    return this.media.get(req.auth.workspaceId, id);
  }
  @Delete(':mediaId') remove(@Req() req: AuthRequest, @Param('mediaId') id: string) {
    return this.media.remove(req.auth.workspaceId, id);
  }
}
