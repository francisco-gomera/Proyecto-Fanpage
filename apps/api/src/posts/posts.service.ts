import { randomUUID } from 'node:crypto';
import {
  lockMedia,
  ensureOutboxEvent,
  cleanupCancelledMediaAssets,
  cleanupTerminalMediaAssets,
} from '@fanpage/database';
import {
  outboxKeys,
  resolvePreviewKey,
  postCalendarQuerySchema,
  postHistoryQuerySchema,
} from '@fanpage/contracts';
import { logger } from '@fanpage/logger';
import { OutboxService } from '../outbox/outbox.service';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  createPostBatchSchema,
  createPostSchema,
  postListQuerySchema,
  updatePostSchema,
  type CreatePostBatchInput,
  type CreatePostInput,
} from '@fanpage/contracts';
import { PrismaService } from '../common/prisma.service';
import { SchedulingService } from '../scheduling/scheduling.service';
import { OBJECT_STORAGE, type ObjectStoragePort } from '../storage/object-storage.port';

const log = logger.child({ context: 'PostsService' });

@Injectable()
export class PostsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(SchedulingService) private readonly scheduling: SchedulingService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStoragePort,
    @Optional() @Inject(OutboxService) private readonly outbox?: OutboxService,
  ) {}

  private listSelect = {
    id: true,
    workspaceId: true,
    publicationGroupId: true,
    facebookPageId: true,
    mediaAssetId: true,
    message: true,
    firstComment: true,
    status: true,
    scheduledFor: true,
    publishedAt: true,
    commentPublishedAt: true,
    timezone: true,
    revision: true,
    facebookPostId: true,
    facebookObjectId: true,
    facebookCommentId: true,
    facebookPermalink: true,
    lastErrorCode: true,
    lastErrorMessage: true,
    createdAt: true,
    updatedAt: true,
    facebookPage: {
      select: {
        id: true,
        name: true,
        pictureUrl: true,
        selectionStatus: true,
        accessStatus: true,
      },
    },
    mediaAsset: {
      select: {
        id: true,
        type: true,
        status: true,
        originalName: true,
        mimeType: true,
        storageKey: true,
        rawStorageKey: true,
        processedStorageKey: true,
        thumbnailStorageKey: true,
        rawDeletedAt: true,
        processedDeletedAt: true,
      },
    },
  };

  private detailInclude = {
    facebookPage: {
      select: {
        id: true,
        name: true,
        pictureUrl: true,
        selectionStatus: true,
        accessStatus: true,
      },
    },
    mediaAsset: {
      select: {
        id: true,
        type: true,
        status: true,
        originalName: true,
        mimeType: true,
        storageKey: true,
        rawStorageKey: true,
        processedStorageKey: true,
        thumbnailStorageKey: true,
        rawDeletedAt: true,
        processedDeletedAt: true,
      },
    },
    attempts: { orderBy: { startedAt: 'desc' as const }, take: 10 },
  };

  private async dependencies(workspaceId: string, pageId: string, mediaId: string) {
    const [page, media] = await Promise.all([
      this.prisma.facebookPage.findFirst({
        where: {
          id: pageId,
          workspaceId,
          selectionStatus: 'SELECTED',
          accessStatus: 'ACTIVE',
        },
      }),
      this.prisma.mediaAsset.findFirst({
        where: {
          id: mediaId,
          workspaceId,
          status: { in: ['VALIDATED', 'UPLOADED', 'PROCESSING'] },
        },
      }),
    ]);
    if (!page) throw new BadRequestException('Page is not active in this workspace');
    if (!media) throw new BadRequestException('Media is not available in this workspace');
  }

  private validateDate(date?: string | null, now = false) {
    if (!date) return null;
    const value = new Date(date);
    if (isNaN(value.getTime())) {
      throw new BadRequestException('Fecha u hora inválida');
    }
    if (
      !now &&
      value.getTime() < Date.now() + Number(process.env.MIN_SCHEDULE_LEAD_SECONDS ?? 60) * 1000
    ) {
      throw new BadRequestException(
        'No se puede programar una publicación en tiempo pasado o inmediato. Selecciona una hora futura.',
      );
    }
    return value;
  }

  async create(userId: string, workspaceId: string, input: CreatePostInput) {
    const value = createPostSchema.parse(input);
    await this.dependencies(workspaceId, value.facebookPageId, value.mediaAssetId);
    const scheduledFor = this.validateDate(value.scheduledFor);
    const publicationGroupId = randomUUID();
    const now = new Date();
    const isImmediate = scheduledFor ? scheduledFor.getTime() <= now.getTime() : false;

    const { post, isReady } = await this.prisma.$transaction(async (tx) => {
      const media = await lockMedia(tx, value.mediaAssetId, workspaceId);
      if (!media) {
        throw new BadRequestException('Media is not available in this workspace');
      }
      if (media.status === 'FAILED') {
        throw new ConflictException('El archivo multimedia falló durante el procesamiento.');
      }
      if (!['VALIDATED', 'UPLOADED', 'PROCESSING'].includes(media.status)) {
        throw new ConflictException(
          'El archivo multimedia todavía no está disponible para publicar.',
        );
      }

      const ready = media.status === 'VALIDATED';
      const postStatus = scheduledFor ? (ready && isImmediate ? 'QUEUED' : 'SCHEDULED') : 'DRAFT';

      const created = await tx.scheduledPost.create({
        data: {
          workspaceId,
          publicationGroupId,
          facebookPageId: value.facebookPageId,
          mediaAssetId: value.mediaAssetId,
          message: value.message,
          firstComment: value.firstComment,
          scheduledFor,
          timezone: value.timezone,
          status: postStatus,
          publishRequestedAt: isImmediate ? now : null,
          lastProgressAt: isImmediate ? now : null,
        },
        include: this.detailInclude,
      });

      await this.audit(userId, workspaceId, 'post.created', created.id, tx);

      if (scheduledFor && ready) {
        await ensureOutboxEvent(tx, {
          dedupeKey: outboxKeys.publish(created.id, created.revision),
          eventType: 'POST_PUBLISH',
          aggregateType: 'ScheduledPost',
          aggregateId: created.id,
          payload: {
            postId: created.id,
            revision: created.revision,
            scheduledFor: isImmediate ? null : scheduledFor.toISOString(),
          },
          scheduledFor: isImmediate ? now : scheduledFor,
        });
      }
      return { post: created, isReady: ready };
    });

    if (scheduledFor && isReady) {
      this.outbox?.notifyRelay();
    }
    return post;
  }

  async createBatch(userId: string, workspaceId: string, input: CreatePostBatchInput) {
    const value = createPostBatchSchema.parse(input);
    const scheduledFor = value.publishNow ? new Date() : this.validateDate(value.scheduledFor);
    if (!scheduledFor) throw new BadRequestException('scheduledFor is required');

    const pages = await this.prisma.facebookPage.findMany({
      where: {
        id: { in: value.facebookPageIds },
        workspaceId,
        selectionStatus: 'SELECTED',
        accessStatus: 'ACTIVE',
      },
      select: { id: true },
    });
    if (pages.length !== value.facebookPageIds.length) {
      throw new BadRequestException('Una o más Pages no están activas en este espacio');
    }

    const publicationGroupId = randomUUID();
    const now = new Date();

    const { posts, isReady } = await this.prisma.$transaction(async (tx) => {
      const media = await lockMedia(tx, value.mediaAssetId, workspaceId);
      if (!media) {
        throw new BadRequestException('Media is not available in this workspace');
      }
      if (media.status === 'FAILED') {
        throw new ConflictException('El archivo multimedia falló durante el procesamiento.');
      }
      if (!['VALIDATED', 'UPLOADED', 'PROCESSING'].includes(media.status)) {
        throw new ConflictException(
          'El archivo multimedia todavía no está disponible para publicar.',
        );
      }

      const ready = media.status === 'VALIDATED';
      const postStatus = (
        ready
          ? value.publishNow
            ? 'QUEUED'
            : 'SCHEDULED'
          : value.publishNow
            ? 'WAITING_MEDIA'
            : 'SCHEDULED'
      ) as 'QUEUED' | 'SCHEDULED' | 'WAITING_MEDIA';

      const postIds = value.facebookPageIds.map(() => randomUUID());
      const postRows = value.facebookPageIds.map((facebookPageId, idx) => ({
        id: postIds[idx]!,
        workspaceId,
        publicationGroupId,
        facebookPageId,
        mediaAssetId: value.mediaAssetId,
        message: value.message,
        firstComment: value.firstComment,
        scheduledFor,
        timezone: value.timezone,
        status: postStatus,
        revision: 1,
        publishRequestedAt: value.publishNow ? now : null,
        lastProgressAt: value.publishNow ? now : null,
      }));

      let createdPosts: any[] = [];
      if (typeof (tx.scheduledPost as any).createManyAndReturn === 'function') {
        createdPosts = await (tx.scheduledPost as any).createManyAndReturn({
          data: postRows,
          select: this.listSelect,
        });
      } else {
        await tx.scheduledPost.createMany({ data: postRows });
        createdPosts = await tx.scheduledPost.findMany({
          where: { id: { in: postIds } },
          select: this.listSelect,
        });
      }

      const auditRows = postIds.map((postId) => ({
        id: randomUUID(),
        actorUserId: userId,
        workspaceId,
        action: 'post.created',
        entityType: 'ScheduledPost',
        entityId: postId,
      }));
      await tx.auditEvent.createMany({ data: auditRows });

      if (ready) {
        const outboxRows = createdPosts.map((p) => ({
          id: randomUUID(),
          dedupeKey: outboxKeys.publish(p.id, p.revision),
          eventType: 'POST_PUBLISH' as const,
          aggregateType: 'ScheduledPost',
          aggregateId: p.id,
          payload: {
            postId: p.id,
            revision: p.revision,
            scheduledFor: value.publishNow ? null : scheduledFor.toISOString(),
          },
          scheduledFor: value.publishNow ? now : scheduledFor,
        }));
        await tx.outboxEvent.createMany({ data: outboxRows, skipDuplicates: true });
      }

      return { posts: createdPosts, isReady: ready };
    });

    if (isReady) {
      this.outbox?.notifyRelay();
    }
    return { posts, count: posts.length };
  }

  async list(workspaceId: string, query: unknown) {
    const value = postListQuerySchema.parse(query);
    const rows = await this.prisma.scheduledPost.findMany({
      where: {
        workspaceId,
        facebookPageId: value.pageId,
        status: value.status ?? { not: 'CANCELLED' },
        scheduledFor: {
          gte: value.from ? new Date(value.from) : undefined,
          lte: value.to ? new Date(value.to) : undefined,
        },
      },
      select: this.listSelect,
      orderBy: [{ scheduledFor: 'asc' }, { id: 'asc' }],
      take: value.limit + 1,
      ...(value.cursor ? { cursor: { id: value.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > value.limit;
    const data = hasMore ? rows.slice(0, value.limit) : rows;
    const dataWithUrls = await Promise.all(
      data.map(async (row) => {
        let previewUrl: string | null = null;
        if (row.mediaAsset) {
          const previewKey = resolvePreviewKey(row.mediaAsset as any);
          if (previewKey) {
            try {
              previewUrl = await this.storage.presignDownload(previewKey, 21600);
            } catch {
              previewUrl = null;
            }
          }
        }
        return { ...row, previewUrl };
      }),
    );
    return { data: dataWithUrls, nextCursor: hasMore ? data.at(-1)?.id : null };
  }

  async calendar(workspaceId: string, query: unknown) {
    const value = postCalendarQuerySchema.parse(query);
    const from = new Date(value.from);
    const to = new Date(value.to);

    const posts = await this.prisma.scheduledPost.findMany({
      where: {
        workspaceId,
        facebookPageId: value.pageId,
        status: value.status ?? { not: 'CANCELLED' },
        scheduledFor: {
          gte: from,
          lte: to,
        },
      },
      select: {
        id: true,
        publicationGroupId: true,
        message: true,
        status: true,
        scheduledFor: true,
        publishedAt: true,
        createdAt: true,
        facebookPage: {
          select: {
            id: true,
            name: true,
            pictureUrl: true,
          },
        },
        mediaAsset: {
          select: {
            id: true,
            type: true,
            status: true,
            storageKey: true,
            rawStorageKey: true,
            processedStorageKey: true,
            thumbnailStorageKey: true,
          },
        },
      },
      orderBy: [{ scheduledFor: 'asc' }, { id: 'asc' }],
    });

    const data = await Promise.all(
      posts.map(async (p) => {
        let previewUrl: string | null = null;
        if (p.mediaAsset) {
          const previewKey = resolvePreviewKey(p.mediaAsset as any);
          if (previewKey) {
            try {
              previewUrl = await this.storage.presignDownload(previewKey, 21600);
            } catch {
              previewUrl = null;
            }
          }
        }
        return {
          id: p.id,
          publicationGroupId: p.publicationGroupId,
          message: p.message,
          status: p.status,
          scheduledFor: p.scheduledFor,
          publishedAt: p.publishedAt,
          createdAt: p.createdAt,
          previewUrl,
          facebookPage: p.facebookPage,
          mediaAsset: p.mediaAsset ? { id: p.mediaAsset.id, type: p.mediaAsset.type } : null,
        };
      }),
    );

    return { data };
  }

  async history(workspaceId: string, query: unknown) {
    const value = postHistoryQuerySchema.parse(query);
    const limit = value.limit;

    const rows = await this.prisma.scheduledPost.findMany({
      where: {
        workspaceId,
        facebookPageId: value.pageId,
        status: {
          in: ['PUBLISHED', 'COMPLETED', 'PUBLISH_FAILED', 'COMMENT_FAILED'],
        },
      },
      select: this.listSelect,
      orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(value.cursor ? { cursor: { id: value.cursor }, skip: 1 } : {}),
    });

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;

    const data = await Promise.all(
      items.map(async (row) => {
        let previewUrl: string | null = null;
        if (row.mediaAsset) {
          const previewKey = resolvePreviewKey(row.mediaAsset as any);
          if (previewKey) {
            try {
              previewUrl = await this.storage.presignDownload(previewKey, 21600);
            } catch {
              previewUrl = null;
            }
          }
        }
        return { ...row, previewUrl };
      }),
    );

    return {
      data,
      nextCursor: hasMore ? items.at(-1)?.id : null,
      hasMore,
    };
  }

  async get(workspaceId: string, id: string) {
    const post = await this.prisma.scheduledPost.findFirst({
      where: { id, workspaceId },
      include: this.detailInclude,
    });
    if (!post) throw new NotFoundException();

    let previewUrl: string | null = null;
    if (post.mediaAsset) {
      const previewKey = resolvePreviewKey(post.mediaAsset as any);
      if (previewKey) {
        try {
          previewUrl = await this.storage.presignDownload(previewKey, 21600);
        } catch {
          previewUrl = null;
        }
      }
    }

    const isVideoCleanedUp = Boolean(
      post.mediaAsset?.processedDeletedAt || post.mediaAsset?.rawDeletedAt,
    );

    let relatedPosts: any[] = [];
    if (post.publicationGroupId) {
      relatedPosts = await this.prisma.scheduledPost.findMany({
        where: { publicationGroupId: post.publicationGroupId, workspaceId },
        select: {
          id: true,
          status: true,
          scheduledFor: true,
          publishedAt: true,
          facebookPermalink: true,
          lastErrorCode: true,
          lastErrorMessage: true,
          facebookPage: {
            select: {
              id: true,
              name: true,
              pictureUrl: true,
              accessStatus: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      });
    } else if (post.mediaAssetId) {
      relatedPosts = await this.prisma.scheduledPost.findMany({
        where: { mediaAssetId: post.mediaAssetId, workspaceId },
        select: {
          id: true,
          status: true,
          scheduledFor: true,
          publishedAt: true,
          facebookPermalink: true,
          lastErrorCode: true,
          lastErrorMessage: true,
          facebookPage: {
            select: {
              id: true,
              name: true,
              pictureUrl: true,
              accessStatus: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      });
    }

    return { ...post, previewUrl, relatedPosts, isVideoCleanedUp };
  }
  async update(userId: string, workspaceId: string, id: string, input: unknown) {
    const existing = await this.get(workspaceId, id);
    if (
      !['DRAFT', 'SCHEDULED', 'WAITING_MEDIA', 'PUBLISH_FAILED', 'COMMENT_FAILED'].includes(
        existing.status,
      )
    )
      throw new ConflictException('La publicación ya no se puede editar en su estado actual.');
    if (existing.facebookObjectId)
      throw new ConflictException('No se puede editar una publicación ya enviada a Facebook.');

    const value = updatePostSchema.parse(input);
    const pageId = value.facebookPageId ?? existing.facebookPageId;
    const mediaId = value.mediaAssetId ?? existing.mediaAssetId;
    await this.dependencies(workspaceId, pageId, mediaId);
    if (existing.status === 'SCHEDULED' || existing.status === 'QUEUED') {
      await this.scheduling.cancel(id, existing.revision);
    }
    const revision = existing.revision + 1;
    const scheduledFor =
      value.scheduledFor === undefined
        ? existing.scheduledFor
        : this.validateDate(value.scheduledFor);

    const { updatedCount, isReady } = await this.prisma.$transaction(async (tx) => {
      let ready = true;
      if (mediaId) {
        const media = await lockMedia(tx, mediaId, workspaceId);
        if (!media) throw new ConflictException('Media no disponible');
        if (media.status === 'FAILED') throw new ConflictException('El archivo multimedia falló.');
        ready = media.status === 'VALIDATED';
      }

      const postStatus = scheduledFor ? 'SCHEDULED' : 'DRAFT';

      const updated = await tx.scheduledPost.updateMany({
        where: {
          id,
          workspaceId,
          revision: existing.revision,
          status: {
            in: ['DRAFT', 'SCHEDULED', 'WAITING_MEDIA', 'PUBLISH_FAILED', 'COMMENT_FAILED'],
          },
          facebookObjectId: null,
        },
        data: {
          ...value,
          scheduledFor,
          revision,
          status: postStatus,
          lastErrorCode: null,
          lastErrorMessage: null,
        },
      });

      if (updated.count === 1 && scheduledFor && ready) {
        await ensureOutboxEvent(tx, {
          dedupeKey: outboxKeys.publish(id, revision),
          eventType: 'POST_PUBLISH',
          aggregateType: 'ScheduledPost',
          aggregateId: id,
          payload: { postId: id, revision, scheduledFor: scheduledFor.toISOString() },
          scheduledFor,
        });
      }

      if (updated.count === 1) {
        await this.audit(userId, workspaceId, 'post.updated', id, tx);
      }

      return { updatedCount: updated.count, isReady: ready };
    });

    if (updatedCount !== 1) {
      throw new ConflictException('El estado cambió concurrentemente. Actualiza la página.');
    }

    if (scheduledFor && isReady) {
      this.outbox?.notifyRelay();
    }
    return this.get(workspaceId, id);
  }
  async remove(userId: string, workspaceId: string, id: string) {
    const post = await this.get(workspaceId, id);
    if (post.facebookObjectId) {
      throw new ConflictException('Las publicaciones enviadas a Facebook no se pueden eliminar.');
    }
    if (['PUBLISHING', 'PROCESSING_MEDIA', 'PUBLISH_UNKNOWN'].includes(post.status)) {
      throw new ConflictException('La publicación está en proceso y no se puede eliminar.');
    }

    if (post.status === 'DRAFT') {
      const deleted = await this.prisma.scheduledPost.deleteMany({
        where: {
          id,
          workspaceId,
          revision: post.revision,
          status: 'DRAFT',
          facebookObjectId: null,
        },
      });
      if (deleted.count !== 1) {
        throw new ConflictException('El borrador cambió concurrentemente. Actualiza la página.');
      }
      await this.audit(userId, workspaceId, 'post.deleted', id);
      return { ok: true, deleted: true };
    }

    // Operational posts: soft cancellation via Compare-and-Swap
    const updated = await this.prisma.scheduledPost.updateMany({
      where: {
        id,
        workspaceId,
        revision: post.revision,
        status: {
          in: ['SCHEDULED', 'QUEUED', 'WAITING_MEDIA', 'PUBLISH_FAILED', 'COMMENT_FAILED'],
        },
        facebookObjectId: null,
      },
      data: {
        status: 'CANCELLED',
        revision: { increment: 1 },
        cancelledAt: new Date(),
      },
    });

    if (updated.count !== 1) {
      throw new ConflictException(
        'El estado de la publicación cambió concurrentemente. Actualiza la página.',
      );
    }

    await this.scheduling.cancel(id, post.revision);
    await this.audit(userId, workspaceId, 'post.cancelled', id);
    return { ok: true, deleted: false };
  }

  async schedule(userId: string, workspaceId: string, id: string, scheduledForInput?: string) {
    const post = await this.get(workspaceId, id);
    if (
      !['DRAFT', 'SCHEDULED', 'WAITING_MEDIA', 'PUBLISH_FAILED'].includes(post.status) ||
      post.facebookObjectId
    ) {
      throw new ConflictException('No se puede programar en el estado actual.');
    }
    const scheduledFor = this.validateDate(scheduledForInput ?? post.scheduledFor?.toISOString());
    if (!scheduledFor) throw new BadRequestException('scheduledFor is required');

    const { updatedCount, isReady } = await this.prisma.$transaction(async (tx) => {
      let ready = true;
      if (post.mediaAssetId) {
        const media = await lockMedia(tx, post.mediaAssetId, workspaceId);
        if (!media) throw new ConflictException('Media no disponible');
        if (media.status === 'FAILED')
          throw new ConflictException('No se puede programar porque el archivo multimedia falló.');
        ready = media.status === 'VALIDATED';
      }

      const nextRevision = post.revision + 1;

      const updated = await tx.scheduledPost.updateMany({
        where: {
          id,
          workspaceId,
          revision: post.revision,
          status: { in: ['DRAFT', 'SCHEDULED', 'WAITING_MEDIA', 'PUBLISH_FAILED'] },
          facebookObjectId: null,
        },
        data: {
          scheduledFor,
          status: 'SCHEDULED',
          revision: { increment: 1 },
          lastErrorCode: null,
          lastErrorMessage: null,
        },
      });

      if (updated.count === 1 && ready) {
        await ensureOutboxEvent(tx, {
          dedupeKey: outboxKeys.publish(id, nextRevision),
          eventType: 'POST_PUBLISH',
          aggregateType: 'ScheduledPost',
          aggregateId: id,
          payload: { postId: id, revision: nextRevision, scheduledFor: scheduledFor.toISOString() },
          scheduledFor,
        });
      }

      if (updated.count === 1) {
        await this.audit(userId, workspaceId, 'post.scheduled', id, tx);
      }

      return { updatedCount: updated.count, isReady: ready };
    });

    if (updatedCount !== 1) {
      throw new ConflictException(
        'El estado cambió concurrentemente. Actualiza e intenta de nuevo.',
      );
    }

    if (isReady) {
      this.outbox?.notifyRelay();
    }
    await this.scheduling.cancel(id, post.revision);
    return this.get(workspaceId, id);
  }

  async publishNow(userId: string, workspaceId: string, id: string) {
    const post = await this.get(workspaceId, id);
    if (
      !['DRAFT', 'SCHEDULED', 'WAITING_MEDIA', 'PUBLISH_FAILED'].includes(post.status) ||
      post.facebookObjectId
    ) {
      throw new ConflictException('No se puede publicar de inmediato en el estado actual.');
    }

    const { updatedCount, isReady } = await this.prisma.$transaction(async (tx) => {
      let ready = true;
      if (post.mediaAssetId) {
        const media = await lockMedia(tx, post.mediaAssetId, workspaceId);
        if (!media) throw new ConflictException('Media no disponible');
        if (media.status === 'FAILED')
          throw new ConflictException('No se puede publicar porque el archivo multimedia falló.');
        ready = media.status === 'VALIDATED';
      }

      const nextRevision = post.revision + 1;
      const now = new Date();

      const updated = await tx.scheduledPost.updateMany({
        where: {
          id,
          workspaceId,
          revision: post.revision,
          status: { in: ['DRAFT', 'SCHEDULED', 'WAITING_MEDIA', 'PUBLISH_FAILED'] },
          facebookObjectId: null,
        },
        data: {
          scheduledFor: now,
          status: ready ? 'QUEUED' : 'WAITING_MEDIA',
          publishRequestedAt: now,
          lastProgressAt: now,
          revision: { increment: 1 },
          lastErrorCode: null,
          lastErrorMessage: null,
        },
      });

      if (updated.count === 1 && ready) {
        await ensureOutboxEvent(tx, {
          dedupeKey: outboxKeys.publish(id, nextRevision),
          eventType: 'POST_PUBLISH',
          aggregateType: 'ScheduledPost',
          aggregateId: id,
          payload: { postId: id, revision: nextRevision, scheduledFor: null },
          scheduledFor: now,
        });
      }

      if (updated.count === 1) {
        await this.audit(userId, workspaceId, 'post.publish_now', id, tx);
      }

      return { updatedCount: updated.count, isReady: ready };
    });

    if (updatedCount !== 1) {
      throw new ConflictException(
        'El estado de la publicación cambió concurrentemente. Actualiza la página.',
      );
    }

    if (isReady) {
      this.outbox?.notifyRelay();
    }
    await this.scheduling.cancel(id, post.revision);
    return this.get(workspaceId, id);
  }

  async cancel(userId: string, workspaceId: string, id: string, cancelAllPages = false) {
    const post = await this.get(workspaceId, id);
    if (post.status === 'PUBLISHING') {
      throw new ConflictException(
        'La publicación se está enviando a Facebook en este instante y no puede cancelarse.',
      );
    }
    if (
      ['PUBLISHED', 'COMPLETED', 'PUBLISH_UNKNOWN'].includes(post.status) ||
      post.facebookObjectId
    ) {
      throw new ConflictException(
        'La publicación ya fue realizada o está en proceso de verificación.',
      );
    }
    if (
      ![
        'DRAFT',
        'SCHEDULED',
        'QUEUED',
        'WAITING_MEDIA',
        'PUBLISH_FAILED',
        'COMMENT_FAILED',
      ].includes(post.status)
    ) {
      throw new ConflictException('Esta publicación no se puede cancelar en su estado actual.');
    }

    const postsToCancel =
      cancelAllPages && (post.publicationGroupId || post.mediaAssetId)
        ? await this.prisma.scheduledPost.findMany({
            where: {
              ...(post.publicationGroupId
                ? { publicationGroupId: post.publicationGroupId }
                : { mediaAssetId: post.mediaAssetId }),
              workspaceId,
              status: {
                in: [
                  'DRAFT',
                  'SCHEDULED',
                  'QUEUED',
                  'WAITING_MEDIA',
                  'PUBLISH_FAILED',
                  'COMMENT_FAILED',
                ],
              },
              facebookObjectId: null,
            },
          })
        : [post];

    let successfulCancels = 0;
    const cancelledPostIds: string[] = [];

    for (const p of postsToCancel) {
      const updated = await this.prisma.scheduledPost.updateMany({
        where: {
          id: p.id,
          workspaceId,
          revision: p.revision,
          status: {
            in: [
              'DRAFT',
              'SCHEDULED',
              'QUEUED',
              'WAITING_MEDIA',
              'PUBLISH_FAILED',
              'COMMENT_FAILED',
            ],
          },
          facebookObjectId: null,
        },
        data: {
          status: 'CANCELLED',
          revision: { increment: 1 },
          cancelledAt: new Date(),
          lastErrorMessage: 'Cancelado por el usuario',
        },
      });

      if (updated.count === 1) {
        successfulCancels++;
        cancelledPostIds.push(p.id);
        await this.scheduling.cancel(p.id, p.revision);
        await this.audit(userId, workspaceId, 'post.cancelled', p.id);
      }
    }

    if (!cancelAllPages && successfulCancels === 0) {
      throw new ConflictException(
        'El estado cambió antes de cancelar (posiblemente comenzó a publicarse). Actualiza la página.',
      );
    }

    // Clean up media in R2 if all remaining posts are cancelled/deleted
    if (post.mediaAssetId && cancelledPostIds.length > 0) {
      await this.cleanupCancelledMediaAsset(post.mediaAssetId, cancelledPostIds);
    }

    return { ok: true, cancelledCount: successfulCancels, deleted: false };
  }

  reschedule(userId: string, workspaceId: string, id: string, value: string) {
    return this.schedule(userId, workspaceId, id, value);
  }
  async retryPublish(userId: string, workspaceId: string, id: string) {
    const post = await this.get(workspaceId, id);
    if (post.status === 'COMMENT_FAILED') {
      throw new ConflictException(
        'La publicación ya existe en Facebook. Usa Reintentar comentario.',
      );
    }
    if (post.status !== 'PUBLISH_FAILED' || post.facebookObjectId) {
      throw new ConflictException(
        'No se puede republicar en el estado actual. Actualiza el detalle.',
      );
    }
    await this.scheduling.assertRetryAvailable(id, post.revision, 'publish');

    const { updatedCount, isReady } = await this.prisma.$transaction(async (tx) => {
      let ready = true;
      if (post.mediaAssetId) {
        const media = await lockMedia(tx, post.mediaAssetId, workspaceId);
        if (!media) throw new ConflictException('Media no disponible');
        if (media.status === 'FAILED')
          throw new ConflictException('No se puede reintentar porque el archivo multimedia falló.');
        ready = media.status === 'VALIDATED';
      }

      const nextRevision = post.revision + 1;
      const now = new Date();

      const updated = await tx.scheduledPost.updateMany({
        where: {
          id,
          workspaceId,
          revision: post.revision,
          status: 'PUBLISH_FAILED',
          facebookObjectId: null,
        },
        data: {
          status: ready ? 'QUEUED' : 'WAITING_MEDIA',
          revision: { increment: 1 },
          lastErrorCode: null,
          lastErrorMessage: null,
        },
      });

      if (updated.count === 1 && ready) {
        await ensureOutboxEvent(tx, {
          dedupeKey: outboxKeys.publish(id, nextRevision),
          eventType: 'POST_PUBLISH',
          aggregateType: 'ScheduledPost',
          aggregateId: id,
          payload: { postId: id, revision: nextRevision, scheduledFor: null },
          scheduledFor: now,
        });
      }

      if (updated.count === 1) {
        await this.audit(userId, workspaceId, 'post.retry_publish', id, tx);
      }

      return { updatedCount: updated.count, isReady: ready };
    });

    if (updatedCount !== 1) throw new ConflictException('El estado cambió. Actualiza el detalle.');

    if (isReady) {
      this.outbox?.notifyRelay();
    }
    return this.get(workspaceId, id);
  }
  async retryComment(userId: string, workspaceId: string, id: string) {
    const post = await this.get(workspaceId, id);
    if (
      post.status !== 'COMMENT_FAILED' ||
      !post.facebookObjectId ||
      post.facebookCommentId ||
      !post.firstComment?.trim()
    ) {
      throw new ConflictException(
        'Sólo se puede reintentar un comentario fallido de una publicación existente. Actualiza el detalle.',
      );
    }
    await this.scheduling.assertRetryAvailable(id, post.revision, 'comment');
    const revision = post.revision + 1;
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.scheduledPost.updateMany({
        where: {
          id,
          workspaceId,
          revision: post.revision,
          status: 'COMMENT_FAILED',
          facebookCommentId: null,
        },
        data: {
          status: 'COMMENT_PENDING',
          revision: { increment: 1 },
          lastErrorCode: null,
          lastErrorMessage: null,
        },
      });
      if (updated.count !== 1)
        throw new ConflictException('El estado cambió. Actualiza el detalle.');

      await ensureOutboxEvent(tx, {
        dedupeKey: outboxKeys.comment(id, revision),
        eventType: 'POST_COMMENT',
        aggregateType: 'ScheduledPost',
        aggregateId: id,
        payload: { postId: id, revision },
        scheduledFor: new Date(),
      });
    });

    this.outbox?.notifyRelay();
    await this.audit(userId, workspaceId, 'post.retry_comment', id);
    return this.get(workspaceId, id);
  }
  async cleanupCancelledMediaAsset(mediaAssetId: string, cancellingPostIds: string[] = []) {
    try {
      const media = await this.prisma.mediaAsset.findUnique({
        where: { id: mediaAssetId },
        include: { posts: { select: { id: true, status: true } } },
      });

      if (!media) return;

      const result = await cleanupCancelledMediaAssets(this.storage, media, cancellingPostIds[0]);

      if (result.allCancelled) {
        await this.prisma.mediaAsset.update({
          where: { id: media.id },
          data: { status: 'DELETED' },
        });
        log.info('Updated mediaAsset status to DELETED', { mediaAssetId: media.id });
      }
    } catch (err) {
      log.error('Error cleaning up media asset on cancellation', err, { mediaAssetId });
    }
  }

  async checkAndCleanupMediaAsset(mediaAssetId: string) {
    try {
      const media = await this.prisma.mediaAsset.findUnique({
        where: { id: mediaAssetId },
        include: { posts: { select: { id: true, status: true } } },
      });

      if (!media) return;
      const cleaned = await cleanupTerminalMediaAssets(this.storage, media);
      if (cleaned) {
        await this.prisma.mediaAsset.update({
          where: { id: media.id },
          data: {
            rawDeletedAt: new Date(),
            processedDeletedAt: new Date(),
          },
        });
        log.info('Deleted video assets from R2. Preserved WebP thumbnail', {
          mediaAssetId: media.id,
        });
      }
    } catch (err) {
      log.error('Error checking/cleaning media asset in API', err, { mediaAssetId });
    }
  }

  async ignore(userId: string, workspaceId: string, id: string) {
    const post = await this.get(workspaceId, id);
    await this.scheduling.cancel(id, post.revision);
    const updated = await this.prisma.scheduledPost.update({
      where: { id },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
        lastErrorCode: null,
        lastErrorMessage: null,
        revision: { increment: 1 },
      },
    });
    await this.audit(userId, workspaceId, 'post.ignored', id);
    if (post.mediaAssetId) {
      await this.checkAndCleanupMediaAsset(post.mediaAssetId);
    }
    return updated;
  }
  private audit(
    actorUserId: string,
    workspaceId: string,
    action: string,
    entityId: string,
    db: any = this.prisma,
  ) {
    return db.auditEvent.create({
      data: { actorUserId, workspaceId, action, entityType: 'ScheduledPost', entityId },
    });
  }
}
