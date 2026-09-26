import { logger } from '@fanpage/logger';
import { DataDeletionService } from './data-deletion.service';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpException,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { startMetaAuthSchema } from '@fanpage/contracts';
import { AuthService } from './auth.service';
import { AuthGuard, type AuthRequest } from '../common/auth.guard';
import { PrismaService } from '../common/prisma.service';
import { OBJECT_STORAGE, type ObjectStoragePort } from '../storage/object-storage.port';
@Controller()
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStoragePort,
    @Inject(DataDeletionService) private readonly dataDeletionService: DataDeletionService,
  ) {}
  @Post('auth/meta/start')
  async start(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const { intent } = startMetaAuthSchema.parse(body ?? {});
    if (intent !== 'SIGNUP_OR_LOGIN') throw new UnauthorizedException();
    const result = await this.auth.start(intent);
    this.setOAuthCookie(response, result.state);
    return result;
  }
  @UseGuards(AuthGuard)
  @Post('facebook/reconnect/start')
  async reconnectStart(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.auth.start('REAUTHORIZE', request.auth.userId);
    this.setOAuthCookie(response, result.state);
    return result;
  }
  @Get('auth/meta/callback') async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') oauthError: string | undefined,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    try {
      if (oauthError || !code || !state)
        throw new BadRequestException({
          code: 'META_LOGIN_CANCELLED',
          message: 'La autorización de Facebook fue cancelada o no se completó.',
        });
      const result = await this.auth.callback(code, state, request.cookies?.oauth_state);
      response.clearCookie('oauth_state', {
        path: '/v1/auth/meta/callback',
        secure: process.env.NODE_ENV === 'production',
        sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      });
      response.cookie('session', result.sessionToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
        maxAge: Number(process.env.SESSION_TTL_SECONDS ?? 604800) * 1000,
        path: '/',
      });
      const primaryWebUrl = process.env.WEB_URL?.split(',')[0]?.trim() ?? 'http://localhost:3000';
      response.redirect(`${primaryWebUrl}${result.nextPath}`);
    } catch (error) {
      logger.error('Meta OAuth callback error', error, { context: 'AuthController' });
      response.clearCookie('oauth_state', {
        path: '/v1/auth/meta/callback',
        secure: process.env.NODE_ENV === 'production',
        sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      });
      const primaryWebUrl = process.env.WEB_URL?.split(',')[0]?.trim() ?? 'http://localhost:3000';
      const failure = this.oauthFailure(error);
      const query = new URLSearchParams({ error: failure.code });
      if (failure.missingPermissions.length)
        query.set('missing', failure.missingPermissions.join(','));
      response.redirect(`${primaryWebUrl}/login?${query.toString()}`);
    }
  }
  @Post('auth/logout') async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.auth.logout(request.cookies?.session);
    response.clearCookie('session', {
      path: '/',
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
    });
    return { ok: true };
  }
  @UseGuards(AuthGuard) @Get('me') me(@Req() request: AuthRequest) {
    return this.prisma.user.findUnique({
      where: { id: request.auth.userId },
      select: {
        id: true,
        email: true,
        displayName: true,
        pictureUrl: true,
        onboardingCompletedAt: true,
        memberships: { select: { workspaceId: true, role: true } },
      },
    });
  }
  @Post('auth/meta/data-deletion')
  async dataDeletion(@Body('signed_request') signedRequest: string) {
    const { userId } = this.dataDeletionService.verifySignedRequest(signedRequest);
    return this.dataDeletionService.processDeletion(userId);
  }

  @Get('data-deletion/status/:code')
  async deletionStatus(@Param('code') code: string) {
    return this.dataDeletionService.getStatus(code);
  }

  private setOAuthCookie(response: Response, state: string) {
    response.cookie('oauth_state', state, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      maxAge: 600000,
      path: '/v1/auth/meta/callback',
    });
  }

  private oauthFailure(error: unknown) {
    const response = error instanceof HttpException ? error.getResponse() : error;
    if (response && typeof response === 'object') {
      const value = response as { code?: unknown; missingPermissions?: unknown };
      return {
        code: typeof value.code === 'string' ? value.code : 'META_LOGIN_FAILED',
        missingPermissions: Array.isArray(value.missingPermissions)
          ? value.missingPermissions.filter(
              (permission): permission is string => typeof permission === 'string',
            )
          : [],
      };
    }
    return { code: 'META_LOGIN_FAILED', missingPermissions: [] as string[] };
  }
}
