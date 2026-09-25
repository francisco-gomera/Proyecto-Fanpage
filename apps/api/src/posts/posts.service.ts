import { lockMedia, ensureOutboxEvent } from '@fanpage/database';
import { outboxKeys } from '@fanpage/contracts';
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
  private include = {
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
      },
    },
    attempts: { orderBy: { startedAt: 'desc' as const }, take: 20 },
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
      const postStatus = scheduledFor ? 'SCHEDULED' : 'DRAFT';

      const created = await tx.scheduledPost.create({
        data: {
          workspaceId,
          facebookPageId: value.facebookPageId,
          mediaAssetId: value.mediaAssetId,
          message: value.message,
          firstComment: value.firstComment,
          scheduledFor,
          timezone: value.timezone,
          status: postStatus,
        },
        include: this.include,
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
            scheduledFor: scheduledFor.toISOString(),
          },
          scheduledFor,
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
      const createdPosts: any[] = [];

      for (const facebookPageId of value.facebookPageIds) {
        const post = await tx.scheduledPost.create({
          data: {
            workspaceId,
            facebookPageId,
            mediaAssetId: value.mediaAssetId,
            message: value.message,
            firstComment: value.firstComment,
            scheduledFor,
            timezone: value.timezone,
            status: ready
              ? value.publishNow
                ? 'QUEUED'
                : 'SCHEDULED'
              : value.publishNow
                ? 'WAITING_MEDIA'
                : 'SCHEDULED',
          },
          include: this.include,
        });

        await this.audit(userId, workspaceId, 'post.created', post.id, tx);

        if (ready) {
          await ensureOutboxEvent(tx, {
            dedupeKey: outboxKeys.publish(post.id, post.revision),
            eventType: 'POST_PUBLISH',
            aggregateType: 'ScheduledPost',
            aggregateId: post.id,
            payload: {
              postId: post.id,
              revision: post.revision,
              scheduledFor: value.publishNow ? null : scheduledFor.toISOString(),
            },
            scheduledFor: value.publishNow ? new Date() : scheduledFor,
          });
        }

        createdPosts.push(post);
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
      include: this.include,
      orderBy: [{ scheduledFor: 'asc' }, { id: 'asc' }],
      take: value.limit + 1,
      ...(value.cursor ? { cursor: { id: value.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > value.limit;
    const data = hasMore ? rows.slice(0, value.limit) : rows;
    const dataWithUrls = await Promise.all(
      data.map(async (row) => {
        let previewUrl: string | null = null;
        if (row.mediaAsset?.storageKey) {
          try {
            if (row.mediaAsset.type === 'VIDEO') {
              const thumbKey = `${row.mediaAsset.storageKey}_thumb.webp`;
              if (await this.storage.exists(thumbKey)) {
                previewUrl = await this.storage.presignDownload(thumbKey, 3600);
              } else {
                previewUrl = await this.storage.presignDownload(row.mediaAsset.storageKey, 3600);
              }
            } else {
              previewUrl = await this.storage.presignDownload(row.mediaAsset.storageKey, 3600);
            }
          } catch {
            // Preview storage failures must not hide publication history.
          }
        }
        return { ...row, previewUrl };
      }),
    );
    return { data: dataWithUrls, nextCursor: hasMore ? data.at(-1)?.id : null };
  }
  async get(workspaceId: string, id: string) {
    const post = await this.prisma.scheduledPost.findFirst({
      where: { id, workspaceId },
      include: this.include,
    });
    if (!post) throw new NotFoundException();
    let previewUrl: string | null = null;
    let isVideoCleanedUp = false;
    if (post.mediaAsset?.storageKey) {
      try {
        if (post.mediaAsset.type === 'VIDEO') {
          const thumbKey = `${post.mediaAsset.storageKey}_thumb.webp`;
          if (await this.storage.exists(thumbKey)) {
            previewUrl = await this.storage.presignDownload(thumbKey, 3600);
          } else {
            previewUrl = await this.storage.presignDownload(post.mediaAsset.storageKey, 3600);
          }
          const rawExists = await this.storage.exists(post.mediaAsset.storageKey);
          isVideoCleanedUp = !rawExists;
        } else {
          previewUrl = await this.storage.presignDownload(post.mediaAsset.storageKey, 3600);
        }
      } catch {
        // The publication remains readable when its optional preview is unavailable.
      }
    }

    let relatedPosts: any[] = [];
    if (post.mediaAssetId) {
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
      cancelAllPages && post.mediaAssetId
        ? await this.prisma.scheduledPost.findMany({
            where: {
              mediaAssetId: post.mediaAssetId,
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
    const updated = await this.prisma.scheduledPost.updateMany({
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
    if (updated.count !== 1) throw new ConflictException('El estado cambió. Actualiza el detalle.');
    // A failed job remains in Redis; a new revision gives the manual retry a new job ID.
    const revision = post.revision + 1;
    if (this.outbox) {
      await this.outbox.createEvent(this.prisma, {
        eventType: 'POST_COMMENT',
        aggregateType: 'ScheduledPost',
        aggregateId: id,
        payload: { postId: id, revision },
        scheduledFor: new Date(),
      });
      this.outbox.notifyRelay();
    }
    try {
      await this.scheduling.enqueueComment(id, revision);
    } catch (error) {
      await this.prisma.scheduledPost.updateMany({
        where: { id, revision, status: 'COMMENT_PENDING' },
        data: {
          status: 'COMMENT_FAILED',
          lastErrorCode: 'QUEUE_ERROR',
          lastErrorMessage: 'No se pudo encolar el comentario.',
        },
      });
      throw error;
    }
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

      // Check if ANY other post using this media (excluding the ones being cancelled right now) is active or published
      const hasActiveOrPublished = media.posts.some(
        (p) =>
          !cancellingPostIds.includes(p.id) &&
          [
            'DRAFT',
            'SCHEDULED',
            'QUEUED',
            'PUBLISHING',
            'PROCESSING_MEDIA',
            'PUBLISHED',
            'COMPLETED',
            'COMMENT_PENDING',
            'PUBLISH_FAILED',
            'COMMENT_FAILED',
          ].includes(p.status),
      );

      // If all posts referencing this mediaAsset are CANCELLED (or deleted):
      if (!hasActiveOrPublished) {
        log.info('All posts for media are cancelled. Deleting video AND image thumbnail from R2', {
          mediaAssetId: media.id,
        });

        // 1. Delete main file (video or image) from R2
        if (await this.storage.exists(media.storageKey)) {
          await this.storage.delete(media.storageKey);
          console.log(
            `[Media Cleanup - Cancelled] Deleted main media from R2: ${media.storageKey}`,
          );
        }

        // 2. Delete WebP thumbnail from R2 if present
        const thumbKey = `${media.storageKey}_thumb.webp`;
        if (await this.storage.exists(thumbKey)) {
          await this.storage.delete(thumbKey);
          log.info('Deleted WebP thumbnail from R2', {
            mediaAssetId: media.id,
            thumbnailKey: thumbKey,
          });
        }

        // 3. Update mediaAsset status to DELETED
        await this.prisma.mediaAsset.update({
          where: { id: media.id },
          data: { status: 'DELETED' },
        });
        log.info('Updated mediaAsset status to DELETED', { mediaAssetId: media.id });
      } else {
        // If there are still completed posts, run the standard cleanup check
        await this.checkAndCleanupMediaAsset(mediaAssetId);
      }
    } catch (err) {
      console.error(
        '[Media Cleanup - Cancelled] Error cleaning up R2 assets on cancellation:',
        err,
      );
    }
  }

  async checkAndCleanupMediaAsset(mediaAssetId: string) {
    try {
      const media = await this.prisma.mediaAsset.findUnique({
        where: { id: mediaAssetId },
        include: { posts: { select: { id: true, status: true } } },
      });

      if (!media || media.type !== 'VIDEO' || media.posts.length === 0) return;

      const hasPending = media.posts.some((p) =>
        ['DRAFT', 'SCHEDULED', 'QUEUED', 'PUBLISHING', 'PROCESSING_MEDIA'].includes(p.status),
      );
      const hasFailed = media.posts.some((p) =>
        ['PUBLISH_FAILED', 'COMMENT_FAILED'].includes(p.status),
      );

      // Only delete if NO posts are pending and NO posts are in error
      if (!hasPending && !hasFailed) {
        console.log(
          `[Media Cleanup API] All pages completed/resolved for video ${media.id}. Deleting raw video from R2: ${media.storageKey}`,
        );
        if (await this.storage.exists(media.storageKey)) {
          await this.storage.delete(media.storageKey);
          console.log(
            `[Media Cleanup API] Deleted ${media.storageKey} from R2. Preserved WebP thumbnail.`,
          );
        }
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
