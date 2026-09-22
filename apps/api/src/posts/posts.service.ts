import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  createPostSchema,
  postListQuerySchema,
  updatePostSchema,
  type CreatePostInput,
} from '@fanpage/contracts';
import { PrismaService } from '../common/prisma.service';
import { SchedulingService } from '../scheduling/scheduling.service';

@Injectable()
export class PostsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(SchedulingService) private readonly scheduling: SchedulingService,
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
      select: { id: true, type: true, status: true, originalName: true, mimeType: true },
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
    if (
      !now &&
      value.getTime() < Date.now() + Number(process.env.MIN_SCHEDULE_LEAD_SECONDS ?? 60) * 1000
    )
      throw new BadRequestException('Scheduled time is too soon');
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
  async list(workspaceId: string, query: unknown) {
    const value = postListQuerySchema.parse(query);
    const rows = await this.prisma.scheduledPost.findMany({
      where: {
        workspaceId,
        facebookPageId: value.pageId,
        status: value.status,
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
    return { data, nextCursor: hasMore ? data.at(-1)?.id : null };
  }
  async get(workspaceId: string, id: string) {
    const post = await this.prisma.scheduledPost.findFirst({
      where: { id, workspaceId },
      include: this.include,
    });
    if (!post) throw new NotFoundException();
    return post;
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
  async cancel(userId: string, workspaceId: string, id: string) {
    const post = await this.get(workspaceId, id);
    if (!['DRAFT', 'SCHEDULED', 'QUEUED', 'PUBLISH_FAILED', 'COMMENT_FAILED'].includes(post.status))
      throw new ConflictException();
    await this.scheduling.cancel(id, post.revision);
    const updated = await this.prisma.scheduledPost.update({
      where: { id },
      data: { status: 'CANCELLED', cancelledAt: new Date(), revision: { increment: 1 } },
    });
    await this.audit(userId, workspaceId, 'post.cancelled', id);
    return updated;
  }
  reschedule(userId: string, workspaceId: string, id: string, value: string) {
    return this.schedule(userId, workspaceId, id, value);
  }
  async retryPublish(userId: string, workspaceId: string, id: string) {
    const post = await this.get(workspaceId, id);
    if (post.status !== 'PUBLISH_FAILED' || post.facebookObjectId) throw new ConflictException();
    const updated = await this.prisma.scheduledPost.update({
      where: { id },
      data: {
        status: 'QUEUED',
        revision: { increment: 1 },
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });
    await this.scheduling.enqueue(id, updated.revision, null);
    await this.audit(userId, workspaceId, 'post.retry_publish', id);
    return updated;
  }
  async retryComment(userId: string, workspaceId: string, id: string) {
    const post = await this.get(workspaceId, id);
    if (post.status !== 'COMMENT_FAILED' || !post.facebookObjectId) throw new ConflictException();
    const updated = await this.prisma.scheduledPost.update({
      where: { id },
      data: { status: 'COMMENT_PENDING', lastErrorCode: null, lastErrorMessage: null },
    });
    await this.scheduling.enqueueComment(id, updated.revision);
    await this.audit(userId, workspaceId, 'post.retry_comment', id);
    return updated;
  }
  private audit(actorUserId: string, workspaceId: string, action: string, entityId: string) {
    return this.prisma.auditEvent.create({
      data: { actorUserId, workspaceId, action, entityType: 'ScheduledPost', entityId },
    });
  }
}
