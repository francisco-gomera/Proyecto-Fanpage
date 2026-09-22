import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../common/prisma.module';
import { MetaGraphClient } from '../meta/meta-graph.client';
import { TokenVaultService } from '../crypto/token-vault.service';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly meta: MetaGraphClient,
    private readonly vault: TokenVaultService,
  ) {}
  async start() {
    const state = randomBytes(32).toString('base64url');
    await this.prisma.oAuthState.create({
      data: { stateHash: hash(state), expiresAt: new Date(Date.now() + 10 * 60_000) },
    });
    const url = new URL(
      `https://www.facebook.com/${process.env.META_GRAPH_API_VERSION}/dialog/oauth`,
    );
    url.searchParams.set('client_id', process.env.META_APP_ID!);
    url.searchParams.set('redirect_uri', process.env.META_REDIRECT_URI!);
    url.searchParams.set('state', state);
    url.searchParams.set('config_id', process.env.META_LOGIN_CONFIGURATION_ID!);
    url.searchParams.set('response_type', 'code');
    return { state, url: url.toString() };
  }
  async callback(code: string, state: string, cookieState?: string) {
    if (
      !cookieState ||
      cookieState.length !== state.length ||
      !timingSafeEqual(Buffer.from(cookieState), Buffer.from(state))
    )
      throw new BadRequestException('Invalid OAuth state');
    const used = await this.prisma.oAuthState.deleteMany({
      where: { stateHash: hash(state), expiresAt: { gt: new Date() } },
    });
    if (used.count !== 1) throw new BadRequestException('Expired OAuth state');
    const exchanged = await this.meta.exchangeCode(code);
    const inspected = await this.meta.inspectToken(exchanged.token);
    if (!inspected.data.is_valid || inspected.data.app_id !== process.env.META_APP_ID)
      throw new UnauthorizedException('Invalid Meta token');
    const required = [
      'pages_show_list',
      'pages_read_engagement',
      'pages_manage_posts',
      'pages_manage_engagement',
    ];
    if (!required.every((scope) => inspected.data.scopes.includes(scope)))
      throw new UnauthorizedException('Missing required Meta permissions');
    const profile = await this.meta.getProfile(exchanged.token);
    const encrypted = this.vault.encrypt(exchanged.token);
    return this.prisma.$transaction(async (tx) => {
      let user = await tx.user.findFirst({
        where: { metaConnections: { some: { metaUserId: profile.id } } },
      });
      if (!user)
        user = await tx.user.create({
          data: {
            email: profile.email,
            displayName: profile.name,
            memberships: {
              create: {
                role: 'OWNER',
                workspace: { create: { name: `${profile.name ?? 'Mi'} workspace` } },
              },
            },
          },
        });
      await tx.metaConnection.upsert({
        where: { userId_metaUserId: { userId: user.id, metaUserId: profile.id } },
        create: {
          userId: user.id,
          metaUserId: profile.id,
          grantedScopes: inspected.data.scopes,
          userTokenCiphertext: encrypted.ciphertext,
          userTokenIv: encrypted.iv,
          userTokenAuthTag: encrypted.authTag,
          encryptionKeyVersion: encrypted.keyVersion,
          tokenExpiresAt: inspected.data.expires_at
            ? new Date(inspected.data.expires_at * 1000)
            : null,
          lastValidatedAt: new Date(),
        },
        update: {
          status: 'ACTIVE',
          grantedScopes: inspected.data.scopes,
          userTokenCiphertext: encrypted.ciphertext,
          userTokenIv: encrypted.iv,
          userTokenAuthTag: encrypted.authTag,
          encryptionKeyVersion: encrypted.keyVersion,
          tokenExpiresAt: inspected.data.expires_at
            ? new Date(inspected.data.expires_at * 1000)
            : null,
          lastValidatedAt: new Date(),
        },
      });
      const sessionToken = randomBytes(32).toString('base64url');
      await tx.session.create({
        data: {
          userId: user.id,
          tokenHash: hash(sessionToken),
          expiresAt: new Date(
            Date.now() + Number(process.env.SESSION_TTL_SECONDS ?? 604800) * 1000,
          ),
        },
      });
      return { sessionToken };
    });
  }
  async logout(token?: string) {
    if (token) await this.prisma.session.deleteMany({ where: { tokenHash: hash(token) } });
  }
}
