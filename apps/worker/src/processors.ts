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
import {
  outboxKeys,
  nextMetaCheckDelayMs,
  formatFacebookPagePostId,
  normalizeFacebookPermalink,
  validateReelVideoMetadata,
  REEL_DAILY_QUOTA,
  REEL_QUOTA_WINDOW_MS,
} from '@fanpage/contracts';
import { isAiReelsEnabled } from '@fanpage/config';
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

  private async persistFacebookPermalink(
    postId: string,
    objectId: string,
    token: string,
    isAiGenerated = false,
    facebookPageId?: string,
    mediaType?: string,
  ) {
    try {
      const identifierMethod = isAiGenerated
        ? this.publisher.getReelIdentifiers?.bind(this.publisher)
        : mediaType === 'VIDEO'
          ? this.publisher.getVideoIdentifiers?.bind(this.publisher)
          : undefined;

      if (identifierMethod) {
        const identifiers = await identifierMethod({
          videoId: objectId,
          pageId: facebookPageId,
          token,
        });
        const normalized = normalizeFacebookPermalink(identifiers.permalink);
        const normalizedPostId =
          formatFacebookPagePostId(facebookPageId, identifiers.postId) ?? identifiers.postId;
        const data: { facebookPermalink?: string; facebookPostId?: string } = {};
        if (normalized) data.facebookPermalink = normalized;
        if (normalizedPostId) data.facebookPostId = normalizedPostId;
        if (Object.keys(data).length > 0) {
          await this.db.scheduledPost.updateMany({
            where: { id: postId },
            data,
          });
        }
        return;
      }

      const permalink = await this.publisher.getPermalink({ objectId, token });
      const normalized = normalizeFacebookPermalink(permalink);
      if (!normalized) return;
      await this.db.scheduledPost.updateMany({
        where: { id: postId },
        data: { facebookPermalink: normalized },
      });
    } catch {
      log.warn('facebook_permalink_fetch_failed', { postId });
    }
  }

  private async post(job: Job<PublishMediaJobV1>) {
    const p = await this.db.scheduledPost.findUnique({
      where: { id: job.data.postId },
      include: { facebookPage: true, mediaAsset: true, coverPhotoAsset: true },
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

    const isAiGenerated = Boolean((post as any).isAiGenerated);
    const persistedVideoId = ((post as any).metaUploadVideoId as string | null | undefined) ?? null;
    const persistedUploadPhase =
      ((post as any).metaUploadPhase as string | null | undefined) ?? null;

    // GATING DEFENSE 3: AI Reels feature flag, media compatibility, and 24h quota deferral
    if (isAiGenerated) {
      if (!isAiReelsEnabled()) {
        await this.db.scheduledPost.updateMany({
          where: {
            id: post.id,
            revision: post.revision,
            facebookObjectId: null,
            status: { in: ['SCHEDULED', 'QUEUED', 'WAITING_MEDIA', 'PUBLISH_FAILED'] },
          },
          data: {
            status: 'PUBLISH_FAILED',
            lastErrorCode: 'AI_REELS_DISABLED',
            lastErrorMessage: 'La publicación de Reels con declaración de IA está desactivada.',
          },
        });
        return;
      }

      if (post.mediaAsset) {
        const validation = validateReelVideoMetadata({
          type: post.mediaAsset.type,
          width: (post.mediaAsset as any).width ?? null,
          height: (post.mediaAsset as any).height ?? null,
          durationMs: (post.mediaAsset as any).durationMs ?? null,
          fps: (post.mediaAsset as any).fps ?? null,
        });
        if (!validation.valid) {
          await this.db.scheduledPost.updateMany({
            where: {
              id: post.id,
              revision: post.revision,
              facebookObjectId: null,
              status: { in: ['SCHEDULED', 'QUEUED', 'WAITING_MEDIA', 'PUBLISH_FAILED'] },
            },
            data: {
              status: 'PUBLISH_FAILED',
              lastErrorCode: validation.code,
              lastErrorMessage: validation.reason,
            },
          });
          return;
        }
      }

      if (!persistedVideoId && typeof this.db.scheduledPost.findMany === 'function') {
        const windowStart = new Date(Date.now() - REEL_QUOTA_WINDOW_MS);
        const recentReels = await this.db.scheduledPost.findMany({
          where: {
            facebookPageId: post.facebookPageId,
            isAiGenerated: true,
            id: { not: post.id },
            status: {
              in: [
                'PUBLISHING',
                'PUBLISH_UNKNOWN',
                'PROCESSING_MEDIA',
                'PUBLISHED',
                'COMMENT_PENDING',
                'COMMENT_FAILED',
                'COMPLETED',
              ],
            },
            OR: [
              { publishedAt: { gte: windowStart } },
              { publishedAt: null, lastProgressAt: { gte: windowStart } },
            ],
          },
          select: {
            publishedAt: true,
            lastProgressAt: true,
            createdAt: true,
          },
        });

        if (recentReels.length >= REEL_DAILY_QUOTA) {
          const timestamps = recentReels
            .map((r) => (r.publishedAt ?? r.lastProgressAt ?? r.createdAt).getTime())
            .sort((a, b) => a - b);
          const oldestMs = timestamps[0] ?? Date.now();
          const deferUntil = new Date(oldestMs + REEL_QUOTA_WINDOW_MS + 60_000);
          const nextRevision = post.revision + 1;

          await this.db.$transaction(async (tx) => {
            const deferred = await tx.scheduledPost.updateMany({
              where: {
                id: post.id,
                revision: post.revision,
                facebookObjectId: null,
                status: { in: ['SCHEDULED', 'QUEUED', 'PUBLISH_FAILED'] },
              },
              data: {
                status: 'SCHEDULED',
                scheduledFor: deferUntil,
                revision: nextRevision,
                lastErrorCode: 'REEL_QUOTA_DEFERRED',
                lastErrorMessage: `Límite de ${REEL_DAILY_QUOTA} Reels en 24 h alcanzado para esta Page. Reprogramado automáticamente.`,
              },
            });
            if (deferred.count === 1) {
              await ensureOutboxEvent(tx, {
                dedupeKey: outboxKeys.publish(post.id, nextRevision),
                eventType: 'POST_PUBLISH',
                aggregateType: 'ScheduledPost',
                aggregateId: post.id,
                payload: {
                  postId: post.id,
                  revision: nextRevision,
                  scheduledFor: deferUntil.toISOString(),
                },
                scheduledFor: deferUntil,
              });
            }
          });
          log.warn('reel_quota_deferred', {
            postId: post.id,
            facebookPageId: post.facebookPageId,
            deferUntil: deferUntil.toISOString(),
          });
          return;
        }
      }
    }

    // Compare-and-Swap to PUBLISHING with progress timestamps
    const now = new Date();
    const locked = await this.db.scheduledPost.updateMany({
      where: {
        id: post.id,
        revision: post.revision,
        status: { in: ['SCHEDULED', 'QUEUED', 'PUBLISH_FAILED'] },
        facebookObjectId: null,
      },
      data: {
        status: 'PUBLISHING',
        publishingStartedAt: now,
        lastProgressAt: now,
      },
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

      // Resolve cover photo URL (only for traditional videos with a custom thumbnail)
      let thumbUrl: string | undefined;
      if (post.mediaAsset.type === 'VIDEO' && !isAiGenerated && post.coverPhotoAsset) {
        const coverKey =
          post.coverPhotoAsset.processedStorageKey ?? post.coverPhotoAsset.storageKey;
        try {
          thumbUrl = await this.storage.getUrl(coverKey);
        } catch {
          log.warn('cover_photo_url_failed', { postId: post.id });
        }
      }

      // Incomplete session recovery: if FINISH was already attempted before interruption,
      // do not re-run FINISH blindly; transition to PUBLISH_UNKNOWN for reconciliation.
      if (isAiGenerated && persistedVideoId && persistedUploadPhase === 'FINISH') {
        await this.handleAmbiguousPublish(
          post.id,
          a.id,
          new Error(
            'Sesión de carga de Reel interrumpida en fase FINISH; requiere reconciliación.',
          ),
        );
        return;
      }

      const result: PublishedObject =
        post.mediaAsset.type === 'IMAGE'
          ? await this.publisher.publishPhoto({
              pageId: post.facebookPage.facebookPageId,
              token,
              mediaUrl,
              message: post.message,
            })
          : isAiGenerated
            ? await this.publisher.publishReel({
                pageId: post.facebookPage.facebookPageId,
                token,
                mediaUrl,
                message: post.message,
                isAiGenerated: true,
                existingUploadVideoId: persistedVideoId,
                existingUploadPhase: persistedUploadPhase,
                openMediaStream:
                  typeof (this.storage as any).getStream === 'function'
                    ? (offset) => (this.storage as any).getStream(activeStorageKey, offset)
                    : undefined,
                onUploadSessionStarted: async ({ videoId, phase }) => {
                  await this.db.scheduledPost.updateMany({
                    where: { id: post.id },
                    data: {
                      metaUploadVideoId: videoId,
                      metaUploadPhase: phase,
                    } as any,
                  });
                },
                onUploadPhaseReached: async (phase) => {
                  await this.db.scheduledPost.updateMany({
                    where: { id: post.id },
                    data: {
                      metaUploadPhase: phase,
                    } as any,
                  });
                },
              })
            : await this.publisher.publishVideo({
                pageId: post.facebookPage.facebookPageId,
                token,
                mediaUrl,
                message: post.message,
                thumbUrl,
              });

      if (result.processingRequired) {
        const checkScheduledFor = new Date(Date.now() + 15000);
        await this.db.$transaction(async (tx) => {
          await tx.scheduledPost.update({
            where: { id: post.id },
            data: {
              facebookObjectId: result.objectId,
              facebookPostId: result.postId,
              status: 'PROCESSING_MEDIA',
              metaProcessingStartedAt: now,
              metaCheckRound: 1,
              lastProgressAt: now,
              lastErrorCode: null,
              lastErrorMessage: null,
            },
          });
          await tx.publicationAttempt.update({
            where: { id: a.id },
            data: {
              status: 'SUCCEEDED',
              finishedAt: new Date(),
              providerRequestId: result.providerRequestId,
              safeResponse: {
                objectId: result.objectId,
                processingRequired: true,
              },
            },
          });
          await ensureOutboxEvent(tx, {
            dedupeKey: outboxKeys.metaCheck(post.id, post.revision, 1),
            eventType: 'POST_MEDIA_CHECK',
            aggregateType: 'ScheduledPost',
            aggregateId: post.id,
            payload: {
              postId: post.id,
              revision: post.revision,
              round: 1,
            },
            scheduledFor: checkScheduledFor,
          });
        });
      } else {
        await this.db.$transaction([
          this.db.scheduledPost.update({
            where: { id: post.id },
            data: {
              facebookObjectId: result.objectId,
              facebookPostId: result.postId,
              status: 'PUBLISHED',
              publishedAt: new Date(),
              lastProgressAt: new Date(),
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
                processingRequired: false,
              },
            },
          }),
        ]);

        const permalinkObjectId = result.postId ?? result.objectId;
        await this.persistFacebookPermalink(
          post.id,
          permalinkObjectId,
          token,
          isAiGenerated,
          post.facebookPage.facebookPageId,
          post.mediaAsset.type,
        );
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

      const attemptStartedAt =
        post.publishingStartedAt ?? post.publishRequestedAt ?? post.updatedAt;

      const reconciled = await this.publisher.reconcilePublishedPost({
        pageId: post.facebookPage.facebookPageId,
        token,
        type: post.mediaAsset.type,
        message: post.message,
        attemptStartedAt,
        isAiGenerated: Boolean((post as any).isAiGenerated),
        persistedVideoId: ((post as any).metaUploadVideoId as string | null | undefined) ?? null,
      });

      if (reconciled && 'ambiguous' in reconciled && reconciled.ambiguous) {
        await this.db.$transaction([
          this.db.scheduledPost.update({
            where: { id: post.id },
            data: {
              status: 'PUBLISH_UNKNOWN',
              lastErrorCode: 'META_RECONCILIATION_AMBIGUOUS',
              lastErrorMessage:
                'Se encontraron múltiples publicaciones coincidentes en Meta. Se requiere revisión manual.',
            },
          }),
          this.db.publicationAttempt.update({
            where: { id: a.id },
            data: {
              status: 'FAILED',
              finishedAt: new Date(),
              errorCode: 'META_RECONCILIATION_AMBIGUOUS',
              errorMessage: 'Múltiples publicaciones coinciden con el mensaje y ventana temporal.',
            },
          }),
        ]);
        return;
      }

      if (reconciled && 'objectId' in reconciled) {
        const now = new Date();
        const permalinkObjectId = reconciled.objectId;
        await this.persistFacebookPermalink(
          post.id,
          permalinkObjectId,
          token,
          Boolean((post as any).isAiGenerated),
          post.facebookPage.facebookPageId,
          post.mediaAsset.type,
        );

        if (reconciled.processingRequired) {
          const checkScheduledFor = new Date(Date.now() + 15000);
          await this.db.$transaction(async (tx) => {
            await tx.scheduledPost.update({
              where: { id: post.id },
              data: {
                facebookObjectId: reconciled.objectId,
                facebookPostId: reconciled.postId,
                status: 'PROCESSING_MEDIA',
                metaProcessingStartedAt: now,
                metaCheckRound: 1,
                lastProgressAt: now,
                lastErrorCode: null,
                lastErrorMessage: null,
              },
            });
            await tx.publicationAttempt.update({
              where: { id: a.id },
              data: {
                status: 'SUCCEEDED',
                finishedAt: now,
                safeResponse: {
                  objectId: reconciled.objectId,
                  processingRequired: true,
                },
              },
            });
            await ensureOutboxEvent(tx, {
              dedupeKey: outboxKeys.metaCheck(post.id, post.revision, 1),
              eventType: 'POST_MEDIA_CHECK',
              aggregateType: 'ScheduledPost',
              aggregateId: post.id,
              payload: {
                postId: post.id,
                revision: post.revision,
                round: 1,
              },
              scheduledFor: checkScheduledFor,
            });
          });
        } else {
          await this.db.$transaction([
            this.db.scheduledPost.update({
              where: { id: post.id },
              data: {
                facebookObjectId: reconciled.objectId,
                facebookPostId: reconciled.postId,
                status: 'PUBLISHED',
                publishedAt: now,
                lastProgressAt: now,
                lastErrorCode: null,
                lastErrorMessage: null,
              },
            }),
            this.db.publicationAttempt.update({
              where: { id: a.id },
              data: {
                status: 'SUCCEEDED',
                finishedAt: now,
                safeResponse: {
                  objectId: reconciled.objectId,
                  processingRequired: false,
                },
              },
            }),
          ]);

          await this.afterPublished(post.id, post.revision, post.firstComment);
        }
      } else {
        // Check if conservative 10 minutes (600_000ms) has elapsed since entering PUBLISH_UNKNOWN (FASE 41)
        const timeSinceAttempt = Date.now() - post.updatedAt.getTime();
        if (timeSinceAttempt > 600_000) {
          // Confirmed failed: post does not exist on Facebook after 10 minutes
          await this.db.$transaction([
            this.db.scheduledPost.update({
              where: { id: post.id },
              data: {
                status: 'PUBLISH_FAILED',
                lastErrorCode: 'META_RECONCILIATION_NOT_FOUND',
                lastErrorMessage:
                  'No se encontró la publicación en Meta tras 10 minutos de verificación. Se confirmó el fallo sin duplicar.',
              },
            }),
            this.db.publicationAttempt.update({
              where: { id: a.id },
              data: {
                status: 'FAILED',
                finishedAt: new Date(),
                errorCode: 'META_RECONCILIATION_NOT_FOUND',
                errorMessage: 'Publicación no encontrada en Meta tras 10 minutos.',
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

  async checkVideo(job: Job<PublishMediaJobV1 & { round?: number }>) {
    const post = await this.post(job);
    if (!post || post.status !== 'PROCESSING_MEDIA' || !post.facebookObjectId) return;
    const round = job.data.round ?? 1;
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

      if (status === 'PROCESSING') {
        const now = new Date();
        const startedAt = post.metaProcessingStartedAt ?? post.updatedAt;
        const elapsedMs = now.getTime() - startedAt.getTime();
        const delayMs = nextMetaCheckDelayMs(elapsedMs);
        const isSlow = elapsedMs > 30 * 60_000;

        await this.db.$transaction(async (tx) => {
          await tx.scheduledPost.update({
            where: { id: post.id },
            data: {
              metaCheckRound: round + 1,
              lastProgressAt: now,
              lastErrorCode: isSlow ? 'META_VIDEO_PROCESSING_SLOW' : post.lastErrorCode,
              lastErrorMessage: isSlow
                ? 'Facebook está tardando más de lo habitual en procesar el vídeo.'
                : post.lastErrorMessage,
            },
          });
          await tx.publicationAttempt.update({
            where: { id: a.id },
            data: {
              status: 'SUCCEEDED',
              finishedAt: now,
              safeResponse: { status: 'PROCESSING', round, elapsedMs },
            },
          });
          await ensureOutboxEvent(tx, {
            dedupeKey: outboxKeys.metaCheck(post.id, post.revision, round + 1),
            eventType: 'POST_MEDIA_CHECK',
            aggregateType: 'ScheduledPost',
            aggregateId: post.id,
            payload: {
              postId: post.id,
              revision: post.revision,
              round: round + 1,
            },
            scheduledFor: new Date(now.getTime() + delayMs),
          });
        });
        return;
      }

      if (status === 'ERROR') {
        await this.db.$transaction([
          this.db.scheduledPost.update({
            where: { id: post.id },
            data: {
              status: 'PUBLISH_FAILED',
              lastErrorCode: 'META_VIDEO_PROCESSING_FAILED',
              lastErrorMessage: 'Meta rechazó o falló al procesar el vídeo.',
            },
          }),
          this.db.publicationAttempt.update({
            where: { id: a.id },
            data: {
              status: 'FAILED',
              finishedAt: new Date(),
              errorCode: 'META_VIDEO_PROCESSING_FAILED',
              errorMessage: 'Meta video processing failed',
            },
          }),
        ]);
        return;
      }

      // Status is READY / COMPLETE
      const now = new Date();
      await this.db.$transaction([
        this.db.scheduledPost.update({
          where: { id: post.id },
          data: {
            status: 'PUBLISHED',
            publishedAt: now,
            lastProgressAt: now,
            lastErrorCode: null,
            lastErrorMessage: null,
          },
        }),
        this.db.publicationAttempt.update({
          where: { id: a.id },
          data: { status: 'SUCCEEDED', finishedAt: now },
        }),
      ]);
      await this.persistFacebookPermalink(
        post.id,
        post.facebookObjectId,
        token,
        Boolean((post as any).isAiGenerated),
        post.facebookPage.facebookPageId,
        post.mediaAsset?.type,
      );
      await this.afterPublished(post.id, post.revision, post.firstComment);
    } catch (error) {
      await this.db.publicationAttempt.update({
        where: { id: a.id },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          errorMessage: error instanceof Error ? error.message : 'Processing check GET failed',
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
      let c: { commentId: string };
      try {
        c = await this.publisher.publishPageComment({
          objectId: post.facebookObjectId,
          token,
          message: post.firstComment,
        });
      } catch (commentErr) {
        const canFallbackToPostId =
          Boolean((post as any).isAiGenerated) &&
          Boolean(post.facebookPostId) &&
          post.facebookPostId !== post.facebookObjectId &&
          !(
            commentErr &&
            typeof commentErr === 'object' &&
            'category' in commentErr &&
            (commentErr as any).category === 'AMBIGUOUS_WRITE'
          );
        if (!canFallbackToPostId) {
          throw commentErr;
        }
        c = await this.publisher.publishPageComment({
          objectId: post.facebookPostId!,
          token,
          message: post.firstComment,
        });
      }

      if (!post.facebookPermalink) {
        await this.persistFacebookPermalink(
          post.id,
          post.facebookObjectId,
          token,
          Boolean((post as any).isAiGenerated),
          post.facebookPage.facebookPageId,
          post.mediaAsset?.type,
        );
      }

      await this.db.$transaction([
        this.db.scheduledPost.update({
          where: { id: post.id },
          data: {
            status: 'COMPLETED',
            facebookCommentId: c.commentId,
            commentPublishedAt: new Date(),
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
        await this.db.mediaAsset.update({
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
      log.error('Error checking/cleaning media asset', err, { mediaAssetId });
    }
  }
}
