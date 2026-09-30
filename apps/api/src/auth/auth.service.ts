import { logger } from '@fanpage/logger';
import { BadRequestException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Prisma, type MetaAuthIntent } from '@fanpage/database';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../common/prisma.service';
import { MetaGraphClient } from '../meta/meta-graph.client';
import { TokenVaultService } from '../crypto/token-vault.service';
import { FacebookPagesService } from '../facebook-pages/facebook-pages.service';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const requiredScopes = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'pages_manage_engagement',
  'read_insights',
];

@Injectable()
export class AuthService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(MetaGraphClient) private readonly meta: MetaGraphClient,
    @Inject(TokenVaultService) private readonly vault: TokenVaultService,
    @Inject(FacebookPagesService) private readonly pages: FacebookPagesService,
  ) {}

  async start(intent: MetaAuthIntent = 'SIGNUP_OR_LOGIN', userId?: string) {
    if (intent === 'REAUTHORIZE' && !userId) throw new UnauthorizedException();
    const state = randomBytes(32).toString('base64url');
    await this.prisma.oAuthState.create({
      data: {
        stateHash: hash(state),
        intent,
        userId,
        expiresAt: new Date(Date.now() + 10 * 60_000),
      },
    });
    await this.audit(userId, 'AUTH_META_STARTED', undefined, { intent });
    const url = new URL(
      `https://www.facebook.com/${process.env.META_GRAPH_API_VERSION}/dialog/oauth`,
    );
    url.searchParams.set('client_id', process.env.META_APP_ID!);
    url.searchParams.set('redirect_uri', process.env.META_REDIRECT_URI!);
    url.searchParams.set('state', state);
    url.searchParams.set('config_id', process.env.META_LOGIN_CONFIGURATION_ID!);
    url.searchParams.set('response_type', 'code');
    return {
      state,
      url: url.toString(),
      configurationId: process.env.META_LOGIN_CONFIGURATION_ID!,
      appId: process.env.META_APP_ID!,
      graphApiVersion: process.env.META_GRAPH_API_VERSION!,
    };
  }

  async callback(code: string, state: string, cookieState?: string) {
    if (
      cookieState &&
      (cookieState.length !== state.length ||
        !timingSafeEqual(Buffer.from(cookieState), Buffer.from(state)))
    ) {
      throw new BadRequestException({
        code: 'META_IDENTITY_MISMATCH',
        message: 'El estado de autenticación no es válido.',
      });
    }
    const storedState = await this.prisma.oAuthState.findUnique({
      where: { stateHash: hash(state) },
    });
    if (!storedState || storedState.expiresAt <= new Date())
      throw new BadRequestException('Expired OAuth state');
    const used = await this.prisma.oAuthState.deleteMany({
      where: { id: storedState.id, expiresAt: { gt: new Date() } },
    });
    if (used.count !== 1) throw new BadRequestException('Expired OAuth state');

    const exchanged = await this.meta.exchangeCode(code);
    const inspected = await this.meta.inspectToken(exchanged.token);
    if (!inspected.data.is_valid || inspected.data.app_id !== process.env.META_APP_ID)
      throw new UnauthorizedException({
        code: 'META_TOKEN_INVALID',
        message: 'Tu conexión con Facebook debe actualizarse.',
      });
    const missingPermissions = requiredScopes.filter(
      (scope) => !inspected.data.scopes.includes(scope),
    );
    if (missingPermissions.length)
      throw new UnauthorizedException({
        code: 'META_PERMISSION_MISSING',
        message: 'Necesitamos los permisos indicados para administrar tus Pages.',
        missingPermissions,
      });

    const profile = await this.meta.getProfile(exchanged.token);
    if (profile.id !== inspected.data.user_id)
      throw new UnauthorizedException({
        code: 'META_IDENTITY_MISMATCH',
        message: 'La identidad devuelta por Meta no coincide con el token.',
      });
    const encrypted = this.vault.encrypt(exchanged.token);
    const tokenExpiresAt = inspected.data.expires_at
      ? new Date(inspected.data.expires_at * 1000)
      : null;

    let account = await this.resolveExistingAccount(
      profile.id,
      profile,
      encrypted,
      inspected.data.scopes,
      tokenExpiresAt,
      storedState.intent,
      storedState.userId,
    );
    let isNewUser = false;
    if (!account) {
      try {
        account = await this.createAccount(
          profile,
          encrypted,
          inspected.data.scopes,
          tokenExpiresAt,
        );
        isNewUser = true;
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002')
          throw error;
        account = await this.resolveExistingAccount(
          profile.id,
          profile,
          encrypted,
          inspected.data.scopes,
          tokenExpiresAt,
          storedState.intent,
          storedState.userId,
        );
        if (!account) throw error;
      }
    }

    try {
      await this.pages.sync(
        account.user.id,
        account.workspaceId,
        storedState.intent === 'REAUTHORIZE' ? 'REAUTHORIZE' : isNewUser ? 'ONBOARDING' : 'SYSTEM',
        account.connectionId,
      );
    } catch (syncError) {
      logger.error('Page sync failed during login callback', syncError, { context: 'AuthService' });
    }

    const sessionToken = randomBytes(32).toString('base64url');
    await this.prisma.session.create({
      data: {
        userId: account.user.id,
        tokenHash: hash(sessionToken),
        expiresAt: new Date(Date.now() + Number(process.env.SESSION_TTL_SECONDS ?? 604800) * 1000),
      },
    });
    await this.audit(account.user.id, 'AUTH_META_COMPLETED', account.workspaceId, {
      intent: storedState.intent,
      isNewUser,
    });
    const onboardingCompleted = Boolean(account.user.onboardingCompletedAt);
    return {
      sessionToken,
      user: {
        id: account.user.id,
        displayName: account.user.displayName,
        pictureUrl: account.user.pictureUrl,
      },
      isNewUser,
      onboardingCompleted,
      nextPath: onboardingCompleted ? '/pages' : '/onboarding/pages',
    };
  }

  async logout(token?: string) {
    if (token) await this.prisma.session.deleteMany({ where: { tokenHash: hash(token) } });
  }

  private async resolveExistingAccount(
    providerUserId: string,
    profile: { name?: string; email?: string; picture?: { data?: { url?: string } } },
    encrypted: { ciphertext: string; iv: string; authTag: string; keyVersion: number },
    scopes: string[],
    tokenExpiresAt: Date | null,
    intent: MetaAuthIntent,
    expectedUserId?: string | null,
  ) {
    const identity = await this.prisma.authIdentity.findUnique({
      where: { provider_providerUserId: { provider: 'FACEBOOK', providerUserId } },
      include: { user: { include: { memberships: { take: 1 } } } },
    });
    if (!identity) {
      if (intent === 'REAUTHORIZE')
        throw new UnauthorizedException({
          code: 'META_IDENTITY_MISMATCH',
          message: 'Debes reautorizar con el mismo perfil de Facebook.',
        });
      return null;
    }
    if (expectedUserId && identity.userId !== expectedUserId)
      throw new UnauthorizedException({
        code: 'META_IDENTITY_MISMATCH',
        message: 'Debes reautorizar con el mismo perfil de Facebook.',
      });
    const workspaceId = identity.user.memberships[0]?.workspaceId;
    if (!workspaceId) throw new Error('User has no workspace');
    const [user, connection] = await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: identity.userId },
        data: {
          displayName: profile.name,
          pictureUrl: profile.picture?.data?.url,
        },
      }),
      this.prisma.metaConnection.upsert({
        where: { userId_metaUserId: { userId: identity.userId, metaUserId: providerUserId } },
        create: {
          userId: identity.userId,
          metaUserId: providerUserId,
          grantedScopes: scopes,
          userTokenCiphertext: encrypted.ciphertext,
          userTokenIv: encrypted.iv,
          userTokenAuthTag: encrypted.authTag,
          encryptionKeyVersion: encrypted.keyVersion,
          tokenExpiresAt,
          lastValidatedAt: new Date(),
        },
        update: {
          status: 'ACTIVE',
          grantedScopes: scopes,
          userTokenCiphertext: encrypted.ciphertext,
          userTokenIv: encrypted.iv,
          userTokenAuthTag: encrypted.authTag,
          encryptionKeyVersion: encrypted.keyVersion,
          tokenExpiresAt,
          lastValidatedAt: new Date(),
        },
      }),
    ]);
    return { user, workspaceId, connectionId: connection.id };
  }

  private async createAccount(
    profile: {
      id: string;
      name?: string;
      email?: string;
      picture?: { data?: { url?: string } };
    },
    encrypted: { ciphertext: string; iv: string; authTag: string; keyVersion: number },
    scopes: string[],
    tokenExpiresAt: Date | null,
  ) {
    const emailInUse = profile.email
      ? await this.prisma.user.findUnique({ where: { email: profile.email }, select: { id: true } })
      : null;
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: emailInUse ? null : profile.email,
          displayName: profile.name,
          pictureUrl: profile.picture?.data?.url,
        },
      });
      const workspace = await tx.workspace.create({
        data: { name: `${profile.name ?? 'Mi'} workspace` },
      });
      await tx.workspaceMember.create({
        data: { userId: user.id, workspaceId: workspace.id, role: 'OWNER' },
      });
      await tx.authIdentity.create({
        data: { userId: user.id, provider: 'FACEBOOK', providerUserId: profile.id },
      });
      const connection = await tx.metaConnection.create({
        data: {
          userId: user.id,
          metaUserId: profile.id,
          grantedScopes: scopes,
          userTokenCiphertext: encrypted.ciphertext,
          userTokenIv: encrypted.iv,
          userTokenAuthTag: encrypted.authTag,
          encryptionKeyVersion: encrypted.keyVersion,
          tokenExpiresAt,
          lastValidatedAt: new Date(),
        },
      });
      await tx.auditEvent.createMany({
        data: [
          {
            actorUserId: user.id,
            workspaceId: workspace.id,
            action: 'USER_CREATED_FROM_META',
            entityType: 'User',
            entityId: user.id,
          },
          {
            actorUserId: user.id,
            workspaceId: workspace.id,
            action: 'META_CONNECTION_CREATED',
            entityType: 'MetaConnection',
            entityId: connection.id,
          },
        ],
      });
      return { user, workspaceId: workspace.id, connectionId: connection.id };
    });
  }

  private audit(
    actorUserId: string | undefined,
    action: string,
    workspaceId?: string,
    metadata?: Prisma.InputJsonValue,
  ) {
    return this.prisma.auditEvent.create({
      data: { actorUserId, workspaceId, action, entityType: 'Auth', metadata },
    });
  }
}
