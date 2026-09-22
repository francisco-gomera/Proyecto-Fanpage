import { Controller, Get, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { AuthGuard, type AuthRequest } from '../common/auth.guard';
import { PrismaService } from '../common/prisma.module';
@Controller() export class AuthController {
  constructor(private readonly auth: AuthService, private readonly prisma: PrismaService) {}
  @Post('auth/meta/start') async start(@Res({ passthrough: true }) response: Response) { const result = await this.auth.start(); response.cookie('oauth_state', result.state, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: 600000, path: '/v1/auth/meta/callback' }); return { url: result.url }; }
  @Get('auth/meta/callback') async callback(@Query('code') code: string, @Query('state') state: string, @Req() request: Request, @Res() response: Response) { const result = await this.auth.callback(code, state, request.cookies?.oauth_state); response.clearCookie('oauth_state', { path: '/v1/auth/meta/callback' }); response.cookie('session', result.sessionToken, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: Number(process.env.SESSION_TTL_SECONDS ?? 604800) * 1000, path: '/' }); response.redirect(`${process.env.WEB_URL}/pages`); }
  @Post('auth/logout') async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) { await this.auth.logout(request.cookies?.session); response.clearCookie('session', { path: '/' }); return { ok: true }; }
  @UseGuards(AuthGuard) @Get('me') me(@Req() request: AuthRequest) { return this.prisma.user.findUnique({ where: { id: request.auth.userId }, select: { id: true, email: true, displayName: true, memberships: { select: { workspaceId: true, role: true } } } }); }
}
