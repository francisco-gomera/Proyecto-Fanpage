import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpException,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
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
      response.clearCookie('oauth_state', { path: '/v1/auth/meta/callback' });
      response.cookie('session', result.sessionToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: Number(process.env.SESSION_TTL_SECONDS ?? 604800) * 1000,
        path: '/',
      });
      response.redirect(`${process.env.WEB_URL}${result.nextPath}`);
    } catch (error: any) {
      const errLog = `[Meta OAuth Callback Error] ${new Date().toISOString()}: ${error?.message || error} ${error?.stack}\n`;
      require('node:fs').appendFileSync('oauth_error.log', errLog);
      console.error(errLog);
      response.clearCookie('oauth_state', { path: '/v1/auth/meta/callback' });
      const failure = this.oauthFailure(error);
      const query = new URLSearchParams({ error: failure.code });
      if (failure.missingPermissions.length)
        query.set('missing', failure.missingPermissions.join(','));
      response.redirect(`${process.env.WEB_URL}/login?${query.toString()}`);
    }
  }
  @Post('auth/logout') async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.auth.logout(request.cookies?.session);
    response.clearCookie('session', { path: '/' });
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
    const [encodedSignature, encodedPayload] = (signedRequest ?? '').split('.');
    if (!encodedSignature || !encodedPayload)
      throw new UnauthorizedException('Invalid signed request');
    const expected = createHmac('sha256', process.env.META_APP_SECRET!)
      .update(encodedPayload)
      .digest();
    const actual = Buffer.from(encodedSignature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new UnauthorizedException('Invalid signed request');
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as {
      user_id?: string;
      algorithm?: string;
    };
    if (payload.algorithm?.toUpperCase() !== 'HMAC-SHA256' || !payload.user_id)
      throw new UnauthorizedException('Invalid signed request');
    const connection = await this.prisma.metaConnection.findFirst({
      where: { metaUserId: payload.user_id },
      include: { user: { include: { memberships: true } } },
    });
    const confirmationCode = randomBytes(18).toString('base64url');
    if (connection) {
      const workspaceIds = connection.user.memberships.map((item) => item.workspaceId);
      const media = await this.prisma.mediaAsset.findMany({
        where: { workspaceId: { in: workspaceIds } },
        select: { storageKey: true },
      });
      await Promise.allSettled(media.map((item) => this.storage.delete(item.storageKey)));
      await this.prisma.$transaction(async (tx) => {
        await tx.scheduledPost.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
        await tx.facebookPage.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
        await tx.mediaAsset.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
        await tx.auditEvent.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
        await tx.workspaceMember.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
        await tx.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
        await tx.user.delete({ where: { id: connection.userId } });
      });
    }
    await this.prisma.dataDeletionRequest.create({
      data: {
        confirmationCode,
        metaUserIdHash: createHash('sha256').update(payload.user_id).digest('hex'),
        completedAt: new Date(),
      },
    });
    return {
      url: `${process.env.WEB_URL}/data-deletion/${confirmationCode}`,
      confirmation_code: confirmationCode,
    };
  }
  @Get('data-deletion/status/:code')
  async deletionStatus(@Param('code') code: string) {
    const request = await this.prisma.dataDeletionRequest.findUnique({
      where: { confirmationCode: code },
      select: { status: true, requestedAt: true, completedAt: true },
    });
    if (!request) throw new NotFoundException();
    return request;
  }

  private setOAuthCookie(response: Response, state: string) {
    response.cookie('oauth_state', state, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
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
