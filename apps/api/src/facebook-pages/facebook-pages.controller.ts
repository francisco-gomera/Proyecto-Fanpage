import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { pageSelectionSchema } from '@fanpage/contracts';
import { AuthGuard, type AuthRequest } from '../common/auth.guard';
import { FacebookPagesService } from './facebook-pages.service';
import { PrismaService } from '../common/prisma.service';

@UseGuards(AuthGuard)
@Controller('facebook/pages')
export class FacebookPagesController {
  constructor(@Inject(FacebookPagesService) private readonly pages: FacebookPagesService) {}

  @Get()
  list(@Req() req: AuthRequest) {
    return this.pages.list(req.auth.workspaceId);
  }

  @Post('sync')
  sync(@Req() req: AuthRequest) {
    return this.pages.sync(req.auth.userId, req.auth.workspaceId, 'MANUAL');
  }

  @Get(':pageId')
  get(@Req() req: AuthRequest, @Param('pageId') id: string) {
    return this.pages.get(req.auth.workspaceId, id);
  }

  @Patch(':pageId/selection')
  selection(@Req() req: AuthRequest, @Param('pageId') id: string, @Body() body: unknown) {
    const { selected } = pageSelectionSchema.parse(body);
    return this.pages.setSelection(req.auth.userId, req.auth.workspaceId, id, selected);
  }
}

@UseGuards(AuthGuard)
@Controller('onboarding')
export class OnboardingController {
  constructor(@Inject(FacebookPagesService) private readonly pages: FacebookPagesService) {}

  @Get('pages')
  list(@Req() req: AuthRequest) {
    return this.pages.list(req.auth.workspaceId);
  }

  @Post('pages/select')
  select(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.pages.selectForOnboarding(req.auth.userId, req.auth.workspaceId, body);
  }

  @Post('complete')
  complete(@Req() req: AuthRequest) {
    return this.pages.completeOnboarding(req.auth.userId, req.auth.workspaceId);
  }
}

@UseGuards(AuthGuard)
@Controller('meta/connection')
export class MetaConnectionController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get()
  async get(@Req() req: AuthRequest) {
    const connection = await this.prisma.metaConnection.findFirst({
      where: { userId: req.auth.userId },
      select: {
        id: true,
        status: true,
        grantedScopes: true,
        tokenExpiresAt: true,
        lastValidatedAt: true,
        syncRuns: {
          select: { status: true, completedAt: true, startedAt: true },
          orderBy: { startedAt: 'desc' },
          take: 1,
        },
      },
    });
    return { connection };
  }
}

@UseGuards(AuthGuard)
@Controller('facebook/connection')
export class FacebookConnectionController {
  constructor(@Inject(FacebookPagesService) private readonly pages: FacebookPagesService) {}

  @Delete()
  remove(@Req() req: AuthRequest) {
    return this.pages.disconnect(req.auth.userId, req.auth.workspaceId);
  }
}
