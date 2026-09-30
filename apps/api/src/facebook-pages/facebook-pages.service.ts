import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, type FacebookPage, type PageSyncTrigger } from '@fanpage/database';
import {
  canAnalyzePage,
  canCommentAsPage,
  canPublishToPage,
  selectPagesSchema,
  type SafeFacebookPageDto,
} from '@fanpage/contracts';
import { PrismaService } from '../common/prisma.service';
import { MetaGraphClient } from '../meta/meta-graph.client';
import { TokenVaultService } from '../crypto/token-vault.service';

const requiredScopes = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'pages_manage_engagement',
  'read_insights',
];

@Injectable()
export class FacebookPagesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(MetaGraphClient) private readonly meta: MetaGraphClient,
    @Inject(TokenVaultService) private readonly vault: TokenVaultService,
  ) {}

  async list(workspaceId: string, selectedOnly = false): Promise<SafeFacebookPageDto[]> {
    const pages = await this.prisma.facebookPage.findMany({
      where: {
        workspaceId,
        ...(selectedOnly ? { selectionStatus: 'SELECTED', accessStatus: 'ACTIVE' } : {}),
      },
      orderBy: [{ selectionStatus: 'desc' }, { name: 'asc' }],
    });
    return pages.map((page) => this.safe(page));
  }

  async get(workspaceId: string, id: string) {
    const page = await this.prisma.facebookPage.findFirst({ where: { id, workspaceId } });
    if (!page) throw new NotFoundException({ code: 'PAGE_NOT_OWNED', message: 'Page not found.' });
    return this.safe(page);
  }

  async sync(
    userId: string,
    workspaceId: string,
    trigger: PageSyncTrigger = 'MANUAL',
    requestedConnectionId?: string,
  ) {
    const connection = await this.prisma.metaConnection.findFirst({
      where: {
        userId,
        status: 'ACTIVE',
        ...(requestedConnectionId ? { id: requestedConnectionId } : {}),
      },
    });
    if (!connection) throw new NotFoundException('No active Meta connection');

    await this.prisma.pageSyncRun.updateMany({
      where: {
        metaConnectionId: connection.id,
        status: 'RUNNING',
        startedAt: { lt: new Date(Date.now() - 15 * 60_000) },
      },
      data: {
        status: 'FAILED',
        errorCode: 'PAGE_SYNC_STALE_LOCK',
        errorMessage: 'La sincronización anterior no terminó y su lock expiró.',
        completedAt: new Date(),
      },
    });

    let run: { id: string };
    try {
      run = await this.prisma.pageSyncRun.create({
        data: { metaConnectionId: connection.id, trigger },
        select: { id: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: 'PAGE_SYNC_IN_PROGRESS',
          message: 'Ya hay una resincronización en curso.',
        });
      }
      throw error;
    }

    const startedAt = new Date();
    await this.audit(userId, workspaceId, 'PAGE_SYNC_STARTED', connection.id, {
      syncRunId: run.id,
      trigger,
    });

    try {
      const token = this.vault.decrypt({
        ciphertext: connection.userTokenCiphertext,
        iv: connection.userTokenIv,
        authTag: connection.userTokenAuthTag,
        keyVersion: connection.encryptionKeyVersion,
      });
      const inspected = await this.meta.inspectToken(token);
      if (!inspected.data.is_valid || inspected.data.app_id !== process.env.META_APP_ID) {
        await this.prisma.metaConnection.update({
          where: { id: connection.id },
          data: { status: 'ERROR', lastValidatedAt: new Date() },
        });
        await this.prisma.facebookPage.updateMany({
          where: { metaConnectionId: connection.id },
          data: { accessStatus: 'TOKEN_ERROR' },
        });
        throw new UnauthorizedException({
          code: 'META_TOKEN_INVALID',
          message: 'Tu conexión con Facebook debe actualizarse.',
        });
      }
      if (!requiredScopes.every((scope) => inspected.data.scopes.includes(scope))) {
        throw new UnauthorizedException({
          code: 'META_PERMISSION_MISSING',
          message: 'Necesitamos los permisos indicados para administrar tus Pages.',
        });
      }

      const remotePages = await this.meta.listManagedPages(token);
      const existing = await this.prisma.facebookPage.findMany({
        where: { metaConnectionId: connection.id },
      });
      const existingByProviderId = new Map(existing.map((page) => [page.facebookPageId, page]));
      const remoteIds = new Set(remotePages.map((page) => page.id));
      const lostPageIds = existing
        .filter(
          (page) => !remoteIds.has(page.facebookPageId) && page.accessStatus !== 'ACCESS_LOST',
        )
        .map((page) => page.id);
      const restoredPageIds = existing
        .filter((page) => remoteIds.has(page.facebookPageId) && page.accessStatus !== 'ACTIVE')
        .map((page) => page.id);
      const newPageIds: string[] = [];
      let restored = 0;

      const accessLost = await this.prisma.$transaction(async (tx) => {
        for (const remote of remotePages) {
          const previous = existingByProviderId.get(remote.id);
          if (previous && previous.accessStatus !== 'ACTIVE') restored += 1;
          const encrypted = this.vault.encrypt(remote.access_token);
          const page = await tx.facebookPage.upsert({
            where: {
              metaConnectionId_facebookPageId: {
                metaConnectionId: connection.id,
                facebookPageId: remote.id,
              },
            },
            create: {
              workspaceId,
              metaConnectionId: connection.id,
              facebookPageId: remote.id,
              name: remote.name,
              pictureUrl: remote.picture?.data?.url,
              selectionStatus: 'AVAILABLE',
              accessStatus: 'ACTIVE',
              grantedTasks: remote.tasks ?? [],
              pageTokenCiphertext: encrypted.ciphertext,
              pageTokenIv: encrypted.iv,
              pageTokenAuthTag: encrypted.authTag,
              encryptionKeyVersion: encrypted.keyVersion,
              lastSeenAt: startedAt,
              lastSyncedAt: startedAt,
            },
            update: {
              name: remote.name,
              pictureUrl: remote.picture?.data?.url,
              accessStatus: 'ACTIVE',
              accessLostAt: null,
              grantedTasks: remote.tasks ?? [],
              pageTokenCiphertext: encrypted.ciphertext,
              pageTokenIv: encrypted.iv,
              pageTokenAuthTag: encrypted.authTag,
              encryptionKeyVersion: encrypted.keyVersion,
              lastSeenAt: startedAt,
              lastSyncedAt: startedAt,
            },
            select: { id: true },
          });
          if (!previous) newPageIds.push(page.id);
        }

        const lost = await tx.facebookPage.updateMany({
          where: {
            metaConnectionId: connection.id,
            OR: [{ lastSeenAt: { lt: startedAt } }, { lastSeenAt: null }],
            accessStatus: { not: 'ACCESS_LOST' },
          },
          data: { accessStatus: 'ACCESS_LOST', accessLostAt: new Date() },
        });
        await tx.pageSyncRun.update({
          where: { id: run.id },
          data: {
            status: 'SUCCEEDED',
            discoveredCount: remotePages.length,
            addedCount: newPageIds.length,
            updatedCount: remotePages.length - newPageIds.length,
            accessLostCount: lost.count,
            restoredCount: restored,
            completedAt: new Date(),
          },
        });
        if (lostPageIds.length)
          await tx.auditEvent.createMany({
            data: lostPageIds.map((id) => ({
              actorUserId: userId,
              workspaceId,
              action: 'PAGE_ACCESS_LOST',
              entityType: 'FacebookPage',
              entityId: id,
            })),
          });
        if (restoredPageIds.length)
          await tx.auditEvent.createMany({
            data: restoredPageIds.map((id) => ({
              actorUserId: userId,
              workspaceId,
              action: 'PAGE_ACCESS_RESTORED',
              entityType: 'FacebookPage',
              entityId: id,
            })),
          });
        return lost.count;
      });

      await this.audit(userId, workspaceId, 'PAGE_SYNC_COMPLETED', connection.id, {
        syncRunId: run.id,
        trigger,
        discovered: remotePages.length,
        added: newPageIds.length,
        accessLost,
        restored,
      });
      return {
        discovered: remotePages.length,
        added: newPageIds.length,
        updated: remotePages.length - newPageIds.length,
        accessLost,
        restored,
        newPageIds,
        pages: await this.list(workspaceId),
      };
    } catch (error) {
      await this.prisma.pageSyncRun.updateMany({
        where: { id: run.id, status: 'RUNNING' },
        data: {
          status: 'FAILED',
          errorCode: this.errorCode(error),
          errorMessage: this.errorMessage(error),
          completedAt: new Date(),
        },
      });
      await this.audit(userId, workspaceId, 'PAGE_SYNC_FAILED', connection.id, {
        syncRunId: run.id,
        trigger,
        errorCode: this.errorCode(error),
      });
      throw error;
    }
  }

  async selectForOnboarding(userId: string, workspaceId: string, input: unknown) {
    const { pageIds } = selectPagesSchema.parse(input);
    const pages = await this.prisma.facebookPage.findMany({
      where: { id: { in: pageIds }, workspaceId, accessStatus: 'ACTIVE' },
    });
    if (pages.length !== pageIds.length)
      throw new BadRequestException({
        code: 'PAGE_NOT_OWNED',
        message: 'Una o más Pages no están disponibles.',
      });
    if (pages.some((page) => !canPublishToPage(page.grantedTasks)))
      throw new BadRequestException({
        code: 'PAGE_CANNOT_PUBLISH',
        message: 'Una o más Pages no permiten publicar.',
      });
    await this.prisma.$transaction([
      this.prisma.facebookPage.updateMany({
        where: { id: { in: pageIds }, workspaceId },
        data: { selectionStatus: 'SELECTED', selectedAt: new Date() },
      }),
      ...pageIds.map((id) =>
        this.prisma.auditEvent.create({
          data: {
            actorUserId: userId,
            workspaceId,
            action: 'PAGE_SELECTED',
            entityType: 'FacebookPage',
            entityId: id,
          },
        }),
      ),
    ]);
    return this.list(workspaceId);
  }

  async completeOnboarding(userId: string, workspaceId: string) {
    const selected = await this.prisma.facebookPage.count({
      where: { workspaceId, selectionStatus: 'SELECTED', accessStatus: 'ACTIVE' },
    });
    if (!selected)
      throw new BadRequestException({
        code: 'ONBOARDING_SELECTION_REQUIRED',
        message: 'Selecciona al menos una Page para continuar.',
      });
    await this.prisma.user.update({
      where: { id: userId },
      data: { onboardingCompletedAt: new Date() },
    });
    return { completed: true, nextPath: '/pages' };
  }

  async setSelection(userId: string, workspaceId: string, id: string, selected: boolean) {
    const page = await this.prisma.facebookPage.findFirst({ where: { id, workspaceId } });
    if (!page) throw new NotFoundException({ code: 'PAGE_NOT_OWNED', message: 'Page not found.' });
    if (selected && page.accessStatus !== 'ACTIVE')
      throw new ConflictException({
        code: 'PAGE_ACCESS_LOST',
        message: 'Ya no tenemos acceso a esta Page. Actualiza el acceso en Facebook.',
      });
    if (selected && !canPublishToPage(page.grantedTasks))
      throw new BadRequestException({
        code: 'PAGE_CANNOT_PUBLISH',
        message: 'Esta Page no concede capacidad para publicar.',
      });
    const updated = await this.prisma.facebookPage.update({
      where: { id },
      data: {
        selectionStatus: selected ? 'SELECTED' : 'DISABLED',
        selectedAt: selected ? (page.selectedAt ?? new Date()) : page.selectedAt,
      },
    });
    await this.audit(userId, workspaceId, selected ? 'PAGE_SELECTED' : 'PAGE_DISABLED', id);
    return this.safe(updated);
  }

  async disconnect(userId: string, workspaceId: string) {
    const replacement = this.vault.encrypt('revoked');
    await this.prisma.$transaction([
      this.prisma.facebookPage.updateMany({
        where: { workspaceId },
        data: { accessStatus: 'ACCESS_LOST', accessLostAt: new Date() },
      }),
      this.prisma.metaConnection.updateMany({
        where: { userId },
        data: {
          status: 'REVOKED',
          userTokenCiphertext: replacement.ciphertext,
          userTokenIv: replacement.iv,
          userTokenAuthTag: replacement.authTag,
          encryptionKeyVersion: replacement.keyVersion,
        },
      }),
      this.prisma.auditEvent.create({
        data: {
          actorUserId: userId,
          workspaceId,
          action: 'META_CONNECTION_REVOKED',
          entityType: 'MetaConnection',
        },
      }),
    ]);
    return { ok: true };
  }

  private safe(page: FacebookPage): SafeFacebookPageDto {
    return {
      id: page.id,
      facebookPageId: page.facebookPageId,
      name: page.name,
      pictureUrl: page.pictureUrl,
      selectionStatus: page.selectionStatus,
      accessStatus: page.accessStatus,
      canPublish: canPublishToPage(page.grantedTasks),
      canComment: canCommentAsPage(page.grantedTasks),
      canAnalyze: canAnalyzePage(page.grantedTasks),
      selectedAt: page.selectedAt?.toISOString() ?? null,
      lastSeenAt: page.lastSeenAt?.toISOString() ?? null,
      lastSyncedAt: page.lastSyncedAt?.toISOString() ?? null,
    };
  }

  private audit(
    actorUserId: string,
    workspaceId: string,
    action: string,
    entityId: string,
    metadata?: Prisma.InputJsonValue,
  ) {
    return this.prisma.auditEvent.create({
      data: { actorUserId, workspaceId, action, entityType: 'MetaConnection', entityId, metadata },
    });
  }

  private errorCode(error: unknown) {
    if (error && typeof error === 'object' && 'code' in error)
      return String(error.code).slice(0, 100);
    return 'META_PAGE_LIST_FAILED';
  }

  private errorMessage(error: unknown) {
    if (error instanceof Error) return error.message.slice(0, 500);
    if (error && typeof error === 'object' && 'userMessage' in error)
      return String(error.userMessage).slice(0, 500);
    return 'No se pudo sincronizar la lista de Pages.';
  }
}
