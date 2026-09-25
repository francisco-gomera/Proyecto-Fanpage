function shouldRetryPublish(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  if ('retryable' in error && (error as any).retryable === true) {
    return true;
  }

  if ('isTransient' in error && (error as any).isTransient === true) {
    return true;
  }

  if (
    'category' in error &&
    ['TRANSIENT', 'RATE_LIMIT'].includes(String((error as any).category))
  ) {
    return true;
  }

  return false;
}

import { logger } from '@fanpage/logger';
import {
  PrismaClient,
  type AttemptStep,
  ensureOutboxEvent,
  cleanupTerminalMediaAssets,
} from '@fanpage/database';
import { Queue, type Job } from 'bullmq';
import type { PublishMediaJobV1 } from '@fanpage/contracts';
import { jobIds, outboxKeys } from '@fanpage/contracts';
import { TokenVault } from '@fanpage/security';
import {
  MetaFacebookPublisher,
  type FacebookPublisher,
  type PublishedObject,
} from './facebook-publisher';
import { WorkerStorage } from './storage';

const log = logger.child({ context: 'Processors' });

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
    if (
      ['CANCELLED', 'COMPLETED', 'COMMENT_PENDING', 'COMMENT_FAILED', 'PROCESSING_MEDIA'].includes(
        post.status,
      )
    )
      return;

    // If post is in PUBLISH_UNKNOWN, trigger reconciliation instead of republishing
    if (post.status === 'PUBLISH_UNKNOWN') {
      await this.reconcilePost(post.id, post.revision);
      return;
    }

    if (post.facebookObjectId) {
      if (post.status === 'PUBLISHED' && post.publishedAt) {
        await this.afterPublished(post.id, post.revision, post.firstComment);
      }
      return;
    }

    // GATING DEFENSE 1: Check media readiness BEFORE attempting or locking
    if (post.mediaAsset) {
      if (post.mediaAsset.status === 'UPLOADED' || post.mediaAsset.status === 'PROCESSING') {
        await this.db.scheduledPost.updateMany({
          where: {
            id: post.id,
            revision: post.revision,
            facebookObjectId: null,
            status: { in: ['SCHEDULED', 'QUEUED', 'PUBLISH_FAILED'] },
          },
          data: {
            status: 'WAITING_MEDIA',
            lastErrorCode: null,
            lastErrorMessage: null,
          },
        });

        log.warn('Publish job skipped: media not ready', {
          postId: post.id,
          revision: post.revision,
          mediaAssetId: post.mediaAssetId,
          mediaStatus: post.mediaAsset.status,
        });

        return; // No throw, no PublicationAttempt, no retry
      }

      if (post.mediaAsset.status === 'FAILED') {
        await this.db.scheduledPost.updateMany({
          where: {
            id: post.id,
            revision: post.revision,
            facebookObjectId: null,
            status: { in: ['SCHEDULED', 'QUEUED', 'WAITING_MEDIA', 'PUBLISH_FAILED'] },
          },
          data: {
            status: 'PUBLISH_FAILED',
            lastErrorCode: 'MEDIA_PROCESSING_FAILED',
            lastErrorMessage: 'El procesamiento del archivo multimedia falló.',
          },
        });

        log.error('Publish job failed: media processing failed', undefined, {
          postId: post.id,
          revision: post.revision,
          mediaAssetId: post.mediaAssetId,
        });

        return; // No throw, no BullMQ retry
      }
    }

    // GATING DEFENSE 2: Check Page status
    if (
      post.facebookPage.selectionStatus !== 'SELECTED' ||
      post.facebookPage.accessStatus !== 'ACTIVE'
    ) {
      await this.db.scheduledPost.updateMany({
        where: {
          id: post.id,
          revision: post.revision,
          facebookObjectId: null,
          status: { in: ['SCHEDULED', 'QUEUED', 'WAITING_MEDIA', 'PUBLISH_FAILED'] },
        },
        data: {
          status: 'PUBLISH_FAILED',
          lastErrorCode: 'PAGE_NOT_PUBLISHABLE',
          lastErrorMessage: 'La Page ya no está seleccionada o perdió el acceso de Meta.',
        },
      });
      return;
    }

    // Compare-and-Swap to PUBLISHING
    const locked = await this.db.scheduledPost.updateMany({
      where: {
        id: post.id,
        revision: post.revision,
        status: { in: ['SCHEDULED', 'QUEUED', 'PUBLISH_FAILED'] },
        facebookObjectId: null,
      },
      data: { status: 'PUBLISHING' },
    });
    if (locked.count !== 1) return;

    const a = await this.attempt(post.id, 'PUBLISH_MEDIA');
    try {
      const token = this.vault.decrypt({
        ciphertext: post.facebookPage.pageTokenCiphertext,
        iv: post.facebookPage.pageTokenIv,
        authTag: post.facebookPage.pageTokenAuthTag,
        keyVersion: post.facebookPage.encryptionKeyVersion,
      });

      const activeStorageKey = post.mediaAsset.processedStorageKey ?? post.mediaAsset.storageKey;
      const mediaUrl = await this.storage.getUrl(activeStorageKey);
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

      if (result.processingRequired) {
        await this.queue.add('check-media-processing', job.data, {
          jobId: jobIds.process(post.id, post.revision),
          delay: 15000,
          priority: 5,
          attempts: 15,
          backoff: { type: 'exponential', delay: 10000 },
          removeOnComplete: { age: 86400, count: 1000 },
          removeOnFail: { age: 86400, count: 1000 },
        });
      } else {
        await this.afterPublished(post.id, post.revision, post.firstComment);
      }
    } catch (error) {
      const isAmbiguous =
        error &&
        typeof error === 'object' &&
        (('category' in error && error.category === 'AMBIGUOUS_WRITE') ||
          ('code' in error && error.code === 'AMBIGUOUS_WRITE'));

      if (isAmbiguous) {
        await this.handleAmbiguousPublish(post.id, a.id, error);
        // Do NOT re-throw to BullMQ for automatic blind retry
        return;
      }

      await this.failed(post.id, a.id, 'PUBLISH_FAILED', error);

      if (shouldRetryPublish(error)) {
        throw error;
      }

      return;
    }
  }

  private async handleAmbiguousPublish(postId: string, attemptId: string, error: unknown) {
    const message = error instanceof Error ? error.message : 'Meta publish result ambiguous';
    await this.db.$transaction([
      this.db.scheduledPost.update({
        where: { id: postId },
        data: {
          status: 'PUBLISH_UNKNOWN',
          lastErrorCode: 'AMBIGUOUS_WRITE',
          lastErrorMessage: message.slice(0, 500),
        },
      }),
      this.db.publicationAttempt.update({
        where: { id: attemptId },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          errorCode: 'AMBIGUOUS_WRITE',
          errorMessage: message.slice(0, 500),
        },
      }),
    ]);
  }

  async reconcilePost(postId: string, revision: number) {
    const post = await this.db.scheduledPost.findUnique({
      where: { id: postId },
      include: { facebookPage: true, mediaAsset: true },
    });
    if (!post || post.revision !== revision || post.status !== 'PUBLISH_UNKNOWN') return;

    const a = await this.attempt(post.id, 'RECONCILE');
    try {
      const token = this.vault.decrypt({
        ciphertext: post.facebookPage.pageTokenCiphertext,
        iv: post.facebookPage.pageTokenIv,
        authTag: post.facebookPage.pageTokenAuthTag,
        keyVersion: post.facebookPage.encryptionKeyVersion,
      });

      const reconciled = await this.publisher.reconcilePublishedPost({
        pageId: post.facebookPage.facebookPageId,
        token,
        type: post.mediaAsset.type,
        message: post.message,
      });

      if (reconciled) {
        await this.db.$transaction([
          this.db.scheduledPost.update({
            where: { id: post.id },
            data: {
              facebookObjectId: reconciled.objectId,
              facebookPostId: reconciled.postId,
              status: reconciled.processingRequired ? 'PROCESSING_MEDIA' : 'PUBLISHED',
              publishedAt: reconciled.processingRequired ? null : new Date(),
              lastErrorCode: null,
              lastErrorMessage: null,
            },
          }),
          this.db.publicationAttempt.update({
            where: { id: a.id },
            data: {
              status: 'SUCCEEDED',
              finishedAt: new Date(),
              safeResponse: {
                objectId: reconciled.objectId,
                processingRequired: reconciled.processingRequired,
              },
            },
          }),
        ]);

        if (reconciled.processingRequired) {
          await this.queue.add(
            'check-media-processing',
            { version: 1, postId: post.id, revision: post.revision },
            {
              jobId: jobIds.process(post.id, post.revision),
              delay: 15000,
              priority: 5,
              attempts: 15,
              backoff: { type: 'exponential', delay: 10000 },
              removeOnComplete: { age: 86400, count: 1000 },
              removeOnFail: { age: 86400, count: 1000 },
            },
          );
        } else {
          await this.afterPublished(post.id, post.revision, post.firstComment);
        }
      } else {
        // Check if sufficient time (e.g. 2 minutes) has elapsed since entering PUBLISH_UNKNOWN
        const timeSinceAttempt = Date.now() - post.updatedAt.getTime();
        if (timeSinceAttempt > 120000) {
          // Confirmed failed: post does not exist on Facebook after 2 minutes
          await this.db.$transaction([
            this.db.scheduledPost.update({
              where: { id: post.id },
              data: {
                status: 'PUBLISH_FAILED',
                lastErrorCode: 'META_RECONCILIATION_NOT_FOUND',
                lastErrorMessage:
                  'No se encontró la publicación en Meta tras verificar. Se confirmó el fallo sin duplicar.',
              },
            }),
            this.db.publicationAttempt.update({
              where: { id: a.id },
              data: {
                status: 'FAILED',
                finishedAt: new Date(),
                errorCode: 'META_RECONCILIATION_NOT_FOUND',
                errorMessage: 'Publicación no encontrada en Meta.',
              },
            }),
          ]);
        } else {
          // Keep in PUBLISH_UNKNOWN for another reconciliation pass
          await this.db.publicationAttempt.update({
            where: { id: a.id },
            data: {
              status: 'RETRYING',
              finishedAt: new Date(),
              errorMessage: 'Aún no encontrada en feed de Meta. Esperando próximo ciclo.',
            },
          });
        }
      }
    } catch (err) {
      await this.db.publicationAttempt.update({
        where: { id: a.id },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          errorMessage: err instanceof Error ? err.message : 'Error en reconciliación',
        },
      });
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
      const isAmbiguous =
        error &&
        typeof error === 'object' &&
        (('category' in error && error.category === 'AMBIGUOUS_WRITE') ||
          ('code' in error && error.code === 'AMBIGUOUS_WRITE'));

      if (isAmbiguous) {
        log.warn('comment_ambiguous_write', { postId: post.id, attemptId: a.id });
        await this.db.$transaction([
          this.db.scheduledPost.update({
            where: { id: post.id },
            data: {
              status: 'COMMENT_FAILED',
              lastErrorCode: 'COMMENT_AMBIGUOUS_WRITE',
              lastErrorMessage:
                'No se pudo confirmar si Meta creó el comentario. No se reintentó automáticamente para evitar duplicados.',
            },
          }),
          this.db.publicationAttempt.update({
            where: { id: a.id },
            data: {
              status: 'FAILED',
              finishedAt: new Date(),
              errorCode: 'COMMENT_AMBIGUOUS_WRITE',
              errorMessage: 'Ambiguous write when posting first comment',
            },
          }),
        ]);
        return;
      }

      await this.failed(post.id, a.id, 'COMMENT_FAILED', error);
      throw error;
    }
  }

  private async afterPublished(postId: string, revision: number, comment: string | null) {
    if (comment?.trim()) {
      await this.db.$transaction(async (tx) => {
        await tx.scheduledPost.update({
          where: { id: postId },
          data: { status: 'COMMENT_PENDING', lastErrorCode: null, lastErrorMessage: null },
        });
        await ensureOutboxEvent(tx, {
          dedupeKey: outboxKeys.comment(postId, revision),
          eventType: 'POST_COMMENT',
          aggregateType: 'ScheduledPost',
          aggregateId: postId,
          payload: { postId, revision },
          scheduledFor: new Date(),
        });
      });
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

      if (!media) return;
      const cleaned = await cleanupTerminalMediaAssets(this.storage, media);
      if (cleaned) {
        log.info('Deleted video assets from R2. Preserved WebP thumbnail', {
          mediaAssetId: media.id,
        });
      }
    } catch (err) {
      log.error('Error checking/cleaning media asset', err, { mediaAssetId });
    }
  }
}
