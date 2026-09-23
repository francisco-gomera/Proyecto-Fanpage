import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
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

@Injectable()
export class PostsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(SchedulingService) private readonly scheduling: SchedulingService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStoragePort,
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
        where: { id: mediaId, workspaceId, status: 'VALIDATED' },
      }),
    ]);
    if (!page) throw new BadRequestException('Page is not active in this workspace');
    if (!media) throw new BadRequestException('Media is not validated in this workspace');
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
    const post = await this.prisma.scheduledPost.create({
      data: {
        workspaceId,
        facebookPageId: value.facebookPageId,
        mediaAssetId: value.mediaAssetId,
        message: value.message,
        firstComment: value.firstComment,
        scheduledFor,
        timezone: value.timezone,
        status: scheduledFor ? 'SCHEDULED' : 'DRAFT',
      },
      include: this.include,
    });
    await this.audit(userId, workspaceId, 'post.created', post.id);
    if (scheduledFor) await this.scheduling.enqueue(post.id, post.revision, scheduledFor);
    return post;
  }
  async createBatch(userId: string, workspaceId: string, input: CreatePostBatchInput) {
    const value = createPostBatchSchema.parse(input);
    const scheduledFor = value.publishNow ? new Date() : this.validateDate(value.scheduledFor);
    if (!scheduledFor) throw new BadRequestException('scheduledFor is required');

    const [pages, media] = await Promise.all([
      this.prisma.facebookPage.findMany({
        where: {
          id: { in: value.facebookPageIds },
          workspaceId,
          selectionStatus: 'SELECTED',
          accessStatus: 'ACTIVE',
        },
        select: { id: true },
      }),
      this.prisma.mediaAsset.findFirst({
        where: { id: value.mediaAssetId, workspaceId, status: 'VALIDATED' },
      }),
    ]);
    if (pages.length !== value.facebookPageIds.length) {
      throw new BadRequestException('Una o más Pages no están activas en este espacio');
    }
    if (!media) throw new BadRequestException('Media is not validated in this workspace');

    const posts = await this.prisma.$transaction(
      value.facebookPageIds.map((facebookPageId) =>
        this.prisma.scheduledPost.create({
          data: {
            workspaceId,
            facebookPageId,
            mediaAssetId: value.mediaAssetId,
            message: value.message,
            firstComment: value.firstComment,
            scheduledFor,
            timezone: value.timezone,
            status: value.publishNow ? 'QUEUED' : 'SCHEDULED',
          },
          include: this.include,
        }),
      ),
    );

    await Promise.all(
      posts.map((post) => this.audit(userId, workspaceId, 'post.created', post.id)),
    );
    await Promise.all(
      posts.map((post) =>
        this.scheduling.enqueue(post.id, post.revision, value.publishNow ? null : scheduledFor),
      ),
    );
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
    if (!['DRAFT', 'SCHEDULED', 'PUBLISH_FAILED', 'COMMENT_FAILED'].includes(existing.status))
      throw new ConflictException('Post can no longer be edited');
    const value = updatePostSchema.parse(input);
    const pageId = value.facebookPageId ?? existing.facebookPageId;
    const mediaId = value.mediaAssetId ?? existing.mediaAssetId;
    await this.dependencies(workspaceId, pageId, mediaId);
    if (existing.status === 'SCHEDULED') await this.scheduling.cancel(id, existing.revision);
    const revision = existing.revision + 1;
    const scheduledFor =
      value.scheduledFor === undefined
        ? existing.scheduledFor
        : this.validateDate(value.scheduledFor);
    const post = await this.prisma.scheduledPost.update({
      where: { id },
      data: {
        ...value,
        scheduledFor,
        revision,
        status: scheduledFor ? 'SCHEDULED' : 'DRAFT',
        lastErrorCode: null,
        lastErrorMessage: null,
      },
      include: this.include,
    });
    if (scheduledFor) await this.scheduling.enqueue(id, revision, scheduledFor);
    await this.audit(userId, workspaceId, 'post.updated', id);
    return post;
  }
  async remove(userId: string, workspaceId: string, id: string) {
    const post = await this.get(workspaceId, id);
    if (post.facebookObjectId) throw new ConflictException('Published posts cannot be deleted');
    await this.scheduling.cancel(id, post.revision);
    await this.prisma.scheduledPost.delete({ where: { id } });
    await this.audit(userId, workspaceId, 'post.deleted', id);
    return { ok: true };
  }
  async schedule(userId: string, workspaceId: string, id: string, scheduledForInput?: string) {
    const post = await this.get(workspaceId, id);
    if (!['DRAFT', 'SCHEDULED', 'PUBLISH_FAILED'].includes(post.status))
      throw new ConflictException();
    const scheduledFor = this.validateDate(scheduledForInput ?? post.scheduledFor?.toISOString());
    if (!scheduledFor) throw new BadRequestException('scheduledFor is required');
    await this.scheduling.cancel(id, post.revision);
    const updated = await this.prisma.scheduledPost.update({
      where: { id },
      data: {
        scheduledFor,
        status: 'SCHEDULED',
        revision: { increment: 1 },
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });
    await this.scheduling.enqueue(id, updated.revision, scheduledFor);
    await this.audit(userId, workspaceId, 'post.scheduled', id);
    return updated;
  }
  async publishNow(userId: string, workspaceId: string, id: string) {
    const post = await this.get(workspaceId, id);
    if (!['DRAFT', 'SCHEDULED', 'PUBLISH_FAILED'].includes(post.status))
      throw new ConflictException();
    await this.scheduling.cancel(id, post.revision);
    const updated = await this.prisma.scheduledPost.update({
      where: { id },
      data: {
        scheduledFor: new Date(),
        status: 'QUEUED',
        revision: { increment: 1 },
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });
    await this.scheduling.enqueue(id, updated.revision, null);
    await this.audit(userId, workspaceId, 'post.publish_now', id);
    return updated;
  }
  async cancel(userId: string, workspaceId: string, id: string, cancelAllPages = false) {
    const post = await this.get(workspaceId, id);
    if (!['DRAFT', 'SCHEDULED', 'QUEUED', 'PUBLISH_FAILED', 'COMMENT_FAILED'].includes(post.status))
      throw new ConflictException('Esta publicación no se puede cancelar');

    const postsToCancel =
      cancelAllPages && post.mediaAssetId
        ? await this.prisma.scheduledPost.findMany({
            where: {
              mediaAssetId: post.mediaAssetId,
              workspaceId,
              status: { in: ['DRAFT', 'SCHEDULED', 'QUEUED', 'PUBLISH_FAILED', 'COMMENT_FAILED'] },
            },
          })
        : [post];

    const postIdsToCancel = postsToCancel.map((p) => p.id);

    // 1. Cancel scheduling jobs
    for (const p of postsToCancel) {
      await this.scheduling.cancel(p.id, p.revision);
      await this.audit(userId, workspaceId, 'post.cancelled', p.id);
    }

    // 2. Clean up media from R2 (video and thumbnail)
    if (post.mediaAssetId) {
      await this.cleanupCancelledMediaAsset(post.mediaAssetId, postIdsToCancel);
    }

    // 3. Delete the post record(s) from database so they do not remain in the calendar or system
    await this.prisma.scheduledPost.deleteMany({
      where: { id: { in: postIdsToCancel } },
    });

    // 4. If no more posts reference the mediaAsset, remove the mediaAsset record as well
    if (post.mediaAssetId) {
      const remaining = await this.prisma.scheduledPost.count({
        where: { mediaAssetId: post.mediaAssetId },
      });
      if (remaining === 0) {
        await this.prisma.mediaAsset.delete({ where: { id: post.mediaAssetId } }).catch(() => {});
      }
    }

    return { ok: true, cancelledCount: postsToCancel.length, deleted: true };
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
    const updated = await this.prisma.scheduledPost.updateMany({
      where: {
        id,
        workspaceId,
        revision: post.revision,
        status: 'PUBLISH_FAILED',
        facebookObjectId: null,
      },
      data: {
        status: 'QUEUED',
        revision: { increment: 1 },
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });
    if (updated.count !== 1) throw new ConflictException('El estado cambió. Actualiza el detalle.');
    const revision = post.revision + 1;
    try {
      await this.scheduling.enqueue(id, revision, null);
    } catch (error) {
      await this.prisma.scheduledPost.updateMany({
        where: { id, revision, status: 'QUEUED' },
        data: {
          status: 'PUBLISH_FAILED',
          lastErrorCode: 'QUEUE_ERROR',
          lastErrorMessage: 'No se pudo encolar el reintento.',
        },
      });
      throw error;
    }
    await this.audit(userId, workspaceId, 'post.retry_publish', id);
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
        console.log(
          `[Media Cleanup - Cancelled] All posts for media ${media.id} are cancelled. Deleting video AND image thumbnail from R2...`,
        );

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
          console.log(`[Media Cleanup - Cancelled] Deleted WebP thumbnail from R2: ${thumbKey}`);
        }

        // 3. Update mediaAsset status to DELETED
        await this.prisma.mediaAsset.update({
          where: { id: media.id },
          data: { status: 'DELETED' },
        });
        console.log(`[Media Cleanup - Cancelled] Updated mediaAsset ${media.id} status to DELETED`);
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
      console.error('[Media Cleanup API] Error checking/cleaning media asset:', err);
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
  private audit(actorUserId: string, workspaceId: string, action: string, entityId: string) {
    return this.prisma.auditEvent.create({
      data: { actorUserId, workspaceId, action, entityType: 'ScheduledPost', entityId },
    });
  }
}
