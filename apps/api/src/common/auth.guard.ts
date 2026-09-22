import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { PrismaService } from './prisma.service';

export type AuthRequest = Request & { auth: { userId: string; workspaceId: string } };
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const token = request.cookies?.session as string | undefined;
    if (!token) throw new UnauthorizedException();
    const session = await this.prisma.session.findFirst({
      where: {
        tokenHash: createHash('sha256').update(token).digest('hex'),
        expiresAt: { gt: new Date() },
      },
      include: { user: { include: { memberships: { take: 1 } } } },
    });
    const membership = session?.user.memberships[0];
    if (!session || !membership) throw new UnauthorizedException();
    request.auth = { userId: session.userId, workspaceId: membership.workspaceId };
    return true;
  }
}
