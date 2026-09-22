import { Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, type AuthRequest } from '../common/auth.guard';
import { FacebookPagesService } from './facebook-pages.service';
import { PrismaService } from '../common/prisma.module';
@UseGuards(AuthGuard)
@Controller('facebook/pages')
export class FacebookPagesController {
  constructor(private readonly pages: FacebookPagesService) {}
  @Get() list(@Req() req: AuthRequest) {
    return this.pages.list(req.auth.workspaceId);
  }
  @Post('sync') sync(@Req() req: AuthRequest) {
    return this.pages.sync(req.auth.userId, req.auth.workspaceId);
  }
  @Get(':pageId') get(@Req() req: AuthRequest, @Param('pageId') id: string) {
    return this.pages.get(req.auth.workspaceId, id);
  }
}
@UseGuards(AuthGuard)
@Controller('meta/connection')
export class MetaConnectionController {
  constructor(private readonly prisma: PrismaService) {}
  @Get() async get(@Req() req: AuthRequest) {
    const connection = await this.prisma.metaConnection.findFirst({
      where: { userId: req.auth.userId },
      select: {
        id: true,
        status: true,
        grantedScopes: true,
        tokenExpiresAt: true,
        lastValidatedAt: true,
      },
    });
    return { connection };
  }
  @Delete() async remove(@Req() req: AuthRequest) {
    await this.prisma.$transaction([
      this.prisma.facebookPage.updateMany({
        where: { workspaceId: req.auth.workspaceId },
        data: { status: 'DISCONNECTED' },
      }),
      this.prisma.metaConnection.updateMany({
        where: { userId: req.auth.userId },
        data: {
          status: 'REVOKED',
          userTokenCiphertext: 'revoked',
          userTokenIv: 'revoked',
          userTokenAuthTag: 'revoked',
        },
      }),
    ]);
    return { ok: true };
  }
}
