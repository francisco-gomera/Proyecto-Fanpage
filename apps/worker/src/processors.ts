import { PrismaClient, type AttemptStep } from '@fanpage/database';
import { Queue, type Job } from 'bullmq';
import type { PublishMediaJobV1 } from '@fanpage/contracts';
import { jobIds } from '@fanpage/contracts';
import { TokenVault } from '@fanpage/security';
import {
  MetaFacebookPublisher,
  type FacebookPublisher,
  type PublishedObject,
} from './facebook-publisher';
import { WorkerStorage } from './storage';
export class Processors {
  constructor(
    private db: PrismaClient,
    private queue: Queue<PublishMediaJobV1>,
    private publisher: FacebookPublisher = new MetaFacebookPublisher(),
    private storage = new WorkerStorage(),
    private vault = new TokenVault(),
  ) {}
  private async post(job: Job<PublishMediaJobV1>) {
    const p = await this.db.scheduledPost.findUnique({
      where: { id: job.data.postId },
      include: { facebookPage: true, mediaAsset: true },
    });
    return !p || p.revision !== job.data.revision ? null : p;
  }
  private async attempt(postId: string, step: AttemptStep) {
    const last = await this.db.publicationAttempt.aggregate({
      where: { scheduledPostId: postId, step },
      _max: { attemptNumber: true },
    });
    return this.db.publicationAttempt.create({
      data: {
        scheduledPostId: postId,
        step,
        status: 'STARTED',
        attemptNumber: (last._max.attemptNumber ?? 0) + 1,
      },
    });
  }
  async publish(job: Job<PublishMediaJobV1>) {
    const post = await this.post(job);
    if (!post) return;
    if (['CANCELLED', 'COMPLETED', 'COMMENT_PENDING', 'COMMENT_FAILED'].includes(post.status))
      return;
    if (post.facebookObjectId) {
      // A stored video ID does not mean Meta has finished processing the video.
      if (post.status === 'PUBLISHED' && post.publishedAt) {
        await this.afterPublished(post.id, post.revision, post.firstComment);
      }
      return;
    }
    const locked = await this.db.scheduledPost.updateMany({
      where: {
        id: post.id,
        revision: post.revision,
        status: { in: ['SCHEDULED', 'QUEUED', 'PUBLISH_FAILED'] },
      },
      data: { status: 'PUBLISHING' },
    });
    if (locked.count !== 1) return;
    const a = await this.attempt(post.id, 'PUBLISH_MEDIA');
    try {
      if (
        post.facebookPage.selectionStatus !== 'SELECTED' ||
        post.facebookPage.accessStatus !== 'ACTIVE'
      ) {
        throw Object.assign(
          new Error('La Page ya no esta seleccionada o perdio el acceso de Meta.'),
          { code: 'PAGE_NOT_PUBLISHABLE', retryable: false },
        );
      }
      const token = this.vault.decrypt({
        ciphertext: post.facebookPage.pageTokenCiphertext,
        iv: post.facebookPage.pageTokenIv,
        authTag: post.facebookPage.pageTokenAuthTag,
        keyVersion: post.facebookPage.encryptionKeyVersion,
      });
      const mediaUrl = await this.storage.getUrl(post.mediaAsset.storageKey);
      const result: PublishedObject =
        post.mediaAsset.type === 'IMAGE'
          ? await this.publisher.publishPhoto({
              pageId: post.facebookPage.facebookPageId,
              token,
              mediaUrl,
              message: post.message,
            })
          : await this.publisher.publishVideo({
              pageId: post.facebookPage.facebookPageId,
              token,
              mediaUrl,
              message: post.message,
            });
      await this.db.$transaction([
        this.db.scheduledPost.update({
          where: { id: post.id },
          data: {
            facebookObjectId: result.objectId,
            facebookPostId: result.postId,
            status: result.processingRequired ? 'PROCESSING_MEDIA' : 'PUBLISHED',
            publishedAt: result.processingRequired ? null : new Date(),
            lastErrorCode: null,
            lastErrorMessage: null,
          },
        }),
        this.db.publicationAttempt.update({
          where: { id: a.id },
          data: {
            status: 'SUCCEEDED',
            finishedAt: new Date(),
            providerRequestId: result.providerRequestId,
            safeResponse: {
              objectId: result.objectId,
              processingRequired: result.processingRequired,
            },
          },
        }),
      ]);
      if (result.processingRequired)
        await this.queue.add('check-media-processing', job.data, {
          jobId: jobIds.process(post.id, post.revision),
          delay: 15000,
          priority: 5,
          attempts: 20,
          backoff: { type: 'exponential', delay: 10000 },
          removeOnComplete: { age: 86400, count: 1000 },
        });
      else await this.afterPublished(post.id, post.revision, post.firstComment);
    } catch (error) {
      await this.failed(post.id, a.id, 'PUBLISH_FAILED', error);
      throw error;
    }
  }
  async checkVideo(job: Job<PublishMediaJobV1>) {
    const post = await this.post(job);
    if (!post || post.status !== 'PROCESSING_MEDIA' || !post.facebookObjectId) return;
    const a = await this.attempt(post.id, 'CHECK_MEDIA_PROCESSING');
    try {
      const token = this.vault.decrypt({
        ciphertext: post.facebookPage.pageTokenCiphertext,
        iv: post.facebookPage.pageTokenIv,
        authTag: post.facebookPage.pageTokenAuthTag,
        keyVersion: post.facebookPage.encryptionKeyVersion,
      });
      const status = await this.publisher.getVideoStatus({
        objectId: post.facebookObjectId,
        token,
      });
      if (status === 'PROCESSING')
        throw Object.assign(new Error('Video is still processing'), { retryable: true });
      if (status === 'ERROR') throw new Error('Meta video processing failed');
      await this.db.$transaction([
        this.db.scheduledPost.update({
          where: { id: post.id },
          data: {
            status: 'PUBLISHED',
            publishedAt: new Date(),
            lastErrorCode: null,
            lastErrorMessage: null,
          },
        }),
        this.db.publicationAttempt.update({
          where: { id: a.id },
          data: { status: 'SUCCEEDED', finishedAt: new Date() },
        }),
      ]);
      await this.afterPublished(post.id, post.revision, post.firstComment);
    } catch (error) {
      await this.db.publicationAttempt.update({
        where: { id: a.id },
        data: {
          status: 'RETRYING',
          finishedAt: new Date(),
          errorMessage: error instanceof Error ? error.message : 'Processing failed',
        },
      });
      throw error;
    }
  }
  async comment(job: Job<PublishMediaJobV1>) {
    const post = await this.post(job);
    if (
      !post ||
      !['COMMENT_PENDING', 'COMMENT_FAILED'].includes(post.status) ||
      !post.facebookObjectId ||
      !post.firstComment?.trim() ||
      post.facebookCommentId
    )
      return;
    const a = await this.attempt(post.id, 'PUBLISH_FIRST_COMMENT');
    try {
      const token = this.vault.decrypt({
        ciphertext: post.facebookPage.pageTokenCiphertext,
        iv: post.facebookPage.pageTokenIv,
        authTag: post.facebookPage.pageTokenAuthTag,
        keyVersion: post.facebookPage.encryptionKeyVersion,
      });
      const c = await this.publisher.publishPageComment({
        objectId: post.facebookObjectId,
        token,
        message: post.firstComment,
      });
      const permalink = await this.publisher
        .getPermalink({ objectId: post.facebookPostId ?? post.facebookObjectId, token })
        .catch(() => null);
      await this.db.$transaction([
        this.db.scheduledPost.update({
          where: { id: post.id },
          data: {
            status: 'COMPLETED',
            facebookCommentId: c.commentId,
            commentPublishedAt: new Date(),
            facebookPermalink: permalink,
            lastErrorCode: null,
            lastErrorMessage: null,
          },
        }),
        this.db.publicationAttempt.update({
          where: { id: a.id },
          data: {
            status: 'SUCCEEDED',
            finishedAt: new Date(),
            safeResponse: { commentId: c.commentId },
          },
        }),
      ]);
      if (post.mediaAssetId) await this.checkAndCleanupMediaAsset(post.mediaAssetId);
    } catch (error) {
      await this.failed(post.id, a.id, 'COMMENT_FAILED', error);
      throw error;
    }
  }
  private async afterPublished(postId: string, revision: number, comment: string | null) {
    if (comment?.trim()) {
      await this.db.scheduledPost.update({
        where: { id: postId },
        data: { status: 'COMMENT_PENDING', lastErrorCode: null, lastErrorMessage: null },
      });
      await this.queue.add(
        'publish-first-comment',
        { version: 1, postId, revision },
        {
          jobId: jobIds.comment(postId, revision),
          priority: 3,
          attempts: 5,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: { age: 86400, count: 1000 },
          removeOnFail: false,
        },
      );
    } else {
      await this.db.scheduledPost.update({
        where: { id: postId },
        data: { status: 'COMPLETED', lastErrorCode: null, lastErrorMessage: null },
      });
    }
    const current = await this.db.scheduledPost.findUnique({
      where: { id: postId },
      select: { mediaAssetId: true },
    });
    if (current?.mediaAssetId) await this.checkAndCleanupMediaAsset(current.mediaAssetId);
  }
  private async failed(
    postId: string,
    attemptId: string,
    status: 'PUBLISH_FAILED' | 'COMMENT_FAILED',
    error: unknown,
  ) {
    const message = error instanceof Error ? error.message : 'Unknown provider error';
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String(error.code).slice(0, 100)
        : 'META_ERROR';
    await this.db.$transaction([
      this.db.scheduledPost.update({
        where: { id: postId },
        data: { status, lastErrorCode: code, lastErrorMessage: message.slice(0, 500) },
      }),
      this.db.publicationAttempt.update({
        where: { id: attemptId },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          errorCode: code,
          errorMessage: message.slice(0, 500),
        },
      }),
    ]);
  }
  private async checkAndCleanupMediaAsset(mediaAssetId: string) {
    try {
      const media = await this.db.mediaAsset.findUnique({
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
          `[Media Cleanup Worker] All pages completed/resolved for video ${media.id}. Deleting raw video from R2...`,
        );
        await this.storage.delete(media.storageKey);
        console.log(
          `[Media Cleanup Worker] Deleted ${media.storageKey} from R2. Preserved WebP thumbnail.`,
        );
      }
    } catch (err) {
      console.error('[Media Cleanup Worker] Error checking/cleaning media asset:', err);
    }
  }
}
