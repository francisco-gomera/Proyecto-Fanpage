import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@fanpage/database';
import { releasePostsForValidatedMediaBulk } from '@fanpage/database';
import { logger } from '@fanpage/logger';
import type { Job } from 'bullmq';
import type { ProcessMediaJob } from '@fanpage/contracts';
import { WorkerStorage } from './storage';
import {
  extractWebpThumbnail,
  optimizeVideo,
  processVideoForPublication,
  selectVideoProcessingStrategy,
  validateAndExtractMetadata,
} from './video-optimizer';

const log = logger.child({ context: 'MediaProcessor' });

export type MediaFailurePhase =
  'DOWNLOAD' | 'PROBE' | 'THUMBNAIL' | 'ENCODE' | 'UPLOAD' | 'FINALIZE_DB';

export type MediaProcessOutcome =
  | { status: 'VALIDATED'; mediaAssetId: string }
  | { status: 'STALE'; mediaAssetId: string }
  | { status: 'TERMINAL_FAILURE'; mediaAssetId: string; phase: MediaFailurePhase };

export function isRetryableMediaError(err: any): boolean {
  if (!err) return false;
  const msg = (err.message || '').toLowerCase();
  const code = (err.code || '').toUpperCase();
  if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND'].includes(code)) return true;
  if (msg.includes('network') || msg.includes('timeout') || msg.includes('socket')) return true;
  if (msg.includes('500') || msg.includes('502') || msg.includes('503') || msg.includes('504'))
    return true;
  return false;
}

export function isRetryableMediaFinalizationError(err: unknown): boolean {
  if (!err) return false;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  const code = (
    err && typeof err === 'object' && 'code' in err ? String((err as any).code) : ''
  ).toUpperCase();

  // Prisma interactive transaction timeout or connection errors
  if (code === 'P2028' || code === 'P2024') return true;
  if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE'].includes(code)) return true;
  if (
    msg.includes('transaction already closed') ||
    msg.includes('transaction not found') ||
    msg.includes('transaction expired') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('connection reset') ||
    msg.includes('socket closed') ||
    msg.includes('connection closed') ||
    msg.includes('network')
  ) {
    return true;
  }
  return false;
}

export class MediaProcessor {
  constructor(
    private db: PrismaClient,
    private storage = new WorkerStorage(),
    private optimizer = {
      validateAndExtractMetadata,
      extractWebpThumbnail,
      optimizeVideo,
      processVideoForPublication,
    },
  ) {}

  async process(job: Job<ProcessMediaJob>): Promise<MediaProcessOutcome> {
    const { mediaAssetId, workspaceId } = job.data;
    const jobGeneration = 'generation' in job.data ? job.data.generation : undefined;

    const media = await this.db.mediaAsset.findFirst({
      where: { id: mediaAssetId, workspaceId },
    });

    if (!media || media.status === 'DELETED') {
      return { status: 'STALE', mediaAssetId };
    }

    if (jobGeneration !== undefined && media.processingGeneration !== jobGeneration) {
      log.info('media_stale_generation_discarded', {
        mediaAssetId,
        jobGeneration,
        currentGeneration: media.processingGeneration,
      });
      return { status: 'STALE', mediaAssetId };
    }

    const generation = jobGeneration ?? media.processingGeneration;
    const leaseId = randomUUID();
    const now = new Date();
    const leaseMs = Number(process.env.MEDIA_PROCESSING_LEASE_MS ?? 600000);
    const leaseUntil = new Date(now.getTime() + leaseMs);

    // CAS lock with lease and generation: only acquire if UPLOADED or if PROCESSING with an expired lease
    const locked = await this.db.mediaAsset.updateMany({
      where: {
        id: media.id,
        processingGeneration: generation,
        OR: [{ status: 'UPLOADED' }, { status: 'PROCESSING', processingLeaseUntil: { lt: now } }],
      },
      data: {
        status: 'PROCESSING',
        processingStatus: 'PROCESSING',
        processingLeaseId: leaseId,
        processingLeaseUntil: leaseUntil,
        processingStartedAt: now,
        processingError: null,
      },
    });

    if (locked.count !== 1) {
      return { status: 'STALE', mediaAssetId };
    }

    log.info('media_lease_acquired', { mediaAssetId: media.id, leaseId, generation });

    if (media.type === 'VIDEO') {
      return this.processVideo(
        media.id,
        workspaceId,
        media.rawStorageKey ?? media.storageKey,
        leaseId,
        generation,
        job,
      );
    } else {
      return this.processImage(
        media.id,
        workspaceId,
        media.rawStorageKey ?? media.storageKey,
        leaseId,
        generation,
        job,
      );
    }
  }

  private async handleProcessingFailure(
    id: string,
    leaseId: string,
    generation: number,
    err: unknown,
    job?: Job<ProcessMediaJob>,
    phase: MediaFailurePhase = 'DOWNLOAD',
  ): Promise<void> {
    const safeMessage = err instanceof Error ? err.message : String(err);
    const errCode = (
      err && typeof err === 'object' && 'code' in err ? String((err as any).code) : ''
    ).toUpperCase();
    if (errCode === 'FFMPEG_TIMEOUT') {
      log.error('media_processing_timeout', { mediaAssetId: id, leaseId, phase });
    }
    log.error('Failed processing media', err, { mediaAssetId: id, leaseId, generation, phase });

    // CRITICAL: If failure happened during DB finalization, physical media was ALREADY successfully
    // processed and uploaded to storage. DO NOT mark MediaAsset as FAILED or ScheduledPosts as PUBLISH_FAILED.
    // Instead, release the lease back to UPLOADED/QUEUED so it can be safely finalized by retry/maintenance.
    if (phase === 'FINALIZE_DB') {
      const released = await this.db.mediaAsset.updateMany({
        where: {
          id,
          status: 'PROCESSING',
          processingGeneration: generation,
          processingLeaseId: leaseId,
        },
        data: {
          status: 'UPLOADED',
          processingStatus: 'QUEUED',
          processingLeaseId: null,
          processingLeaseUntil: null,
          processingError: safeMessage,
        },
      });

      if (released.count !== 1) {
        log.warn('media_stale_attempt_discarded', {
          mediaAssetId: id,
          leaseId,
          generation,
          reason: 'stale finalization failure lost lease or generation changed',
        });
        return;
      }

      log.warn('media_finalization_failure_requeued', {
        mediaAssetId: id,
        leaseId,
        generation,
        error: safeMessage,
      });
      return;
    }

    const maxAttempts = Number(job?.opts?.attempts ?? 1);
    const attemptsMade = Number(job?.attemptsMade ?? 0);
    const willRetry = isRetryableMediaError(err) && attemptsMade + 1 < maxAttempts;

    if (willRetry) {
      // CAS check: only release and re-queue if this worker still holds the lease and matching generation
      const released = await this.db.mediaAsset.updateMany({
        where: {
          id,
          status: 'PROCESSING',
          processingGeneration: generation,
          processingLeaseId: leaseId,
        },
        data: {
          status: 'UPLOADED',
          processingStatus: 'QUEUED',
          processingLeaseId: null,
          processingLeaseUntil: null,
          processingError: safeMessage,
        },
      });

      if (released.count !== 1) {
        log.warn('media_stale_attempt_discarded', {
          mediaAssetId: id,
          leaseId,
          generation,
          reason: 'stale retry attempt lost lease or generation changed',
        });
        return;
      }

      log.warn('media_processing_retry', {
        mediaAssetId: id,
        leaseId,
        generation,
        error: safeMessage,
      });
      throw err;
    }

    // Terminal failure: verify lease ownership and generation before marking FAILED or updating dependent posts
    await this.db.$transaction(async (tx) => {
      const failed = await tx.mediaAsset.updateMany({
        where: {
          id,
          status: 'PROCESSING',
          processingGeneration: generation,
          processingLeaseId: leaseId,
        },
        data: {
          status: 'FAILED',
          processingStatus: 'FAILED',
          processingLeaseId: null,
          processingLeaseUntil: null,
          processingError: safeMessage,
        },
      });

      if (failed.count !== 1) {
        log.warn('media_stale_attempt_discarded', {
          mediaAssetId: id,
          leaseId,
          generation,
          reason: 'stale terminal attempt lost lease or generation changed',
        });
        return;
      }

      log.error('media_processing_terminal_failure', {
        mediaAssetId: id,
        leaseId,
        generation,
        phase,
        error: safeMessage,
      });

      await tx.scheduledPost.updateMany({
        where: {
          mediaAssetId: id,
          facebookObjectId: null,
          status: { in: ['WAITING_MEDIA', 'SCHEDULED', 'QUEUED'] },
        },
        data: {
          status: 'PUBLISH_FAILED',
          lastErrorCode: 'MEDIA_PROCESSING_FAILED',
          lastErrorMessage: 'No fue posible preparar el archivo multimedia para publicar.',
        },
      });
    });

    // Clean return on terminal failure to avoid redundant BullMQ retry storm
    return;
  }

  private startLeaseHeartbeat(id: string, leaseId: string, generation: number) {
    const intervalMs = Number(process.env.MEDIA_LEASE_HEARTBEAT_MS ?? 60000);
    const leaseMs = Number(process.env.MEDIA_PROCESSING_LEASE_MS ?? 600000);

    const timer = setInterval(() => {
      void this.db.mediaAsset
        .updateMany({
          where: {
            id,
            status: 'PROCESSING',
            processingGeneration: generation,
            processingLeaseId: leaseId,
          },
          data: {
            processingLeaseUntil: new Date(Date.now() + leaseMs),
          },
        })
        .then((res) => {
          if (res.count === 1) {
            log.info('media_lease_renewed', { mediaAssetId: id, leaseId, generation });
          }
        })
        .catch((error) => {
          log.warn('Failed to renew media lease', {
            mediaAssetId: id,
            leaseId,
            generation,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }, intervalMs);

    timer.unref();
    return timer;
  }

  private async finalizeProcessedVideo(params: {
    id: string;
    rawKey: string;
    processedKey: string;
    thumbKey: string;
    leaseId: string;
    generation: number;
    sizeBytes: number;
    durationSec: number;
    width: number | null;
    height: number | null;
    fps: number | null;
  }): Promise<{ status: 'VALIDATED' | 'STALE'; releasedCount: number }> {
    const tFinalize = performance.now();
    log.info('media_finalization_started', {
      mediaAssetId: params.id,
      leaseId: params.leaseId,
      generation: params.generation,
    });

    const result = await this.db.$transaction(
      async (tx) => {
        const res = await tx.mediaAsset.updateMany({
          where: {
            id: params.id,
            status: 'PROCESSING',
            processingGeneration: params.generation,
            processingLeaseId: params.leaseId,
          },
          data: {
            status: 'VALIDATED',
            processingStatus: 'COMPLETED',
            rawStorageKey: params.rawKey,
            processedStorageKey: params.processedKey,
            thumbnailStorageKey: params.thumbKey,
            storageKey: params.processedKey,
            sizeBytes: BigInt(params.sizeBytes),
            mimeType: 'video/mp4',
            durationMs: params.durationSec > 0 ? Math.round(params.durationSec * 1000) : null,
            width: params.width ?? null,
            height: params.height ?? null,
            fps: params.fps ?? null,
            processingLeaseId: null,
            processingLeaseUntil: null,
            processingError: null,
          },
        });

        if (res.count !== 1) {
          return { status: 'STALE' as const, releasedCount: 0 };
        }

        const tRelease = performance.now();
        const releaseResult = await releasePostsForValidatedMediaBulk(tx, params.id);
        const releaseMs = Math.round(performance.now() - tRelease);

        log.info('media_post_release_bulk_completed', {
          mediaAssetId: params.id,
          releasedCount: releaseResult.releasedCount,
          queuedCount: releaseResult.queuedCount,
          scheduledCount: releaseResult.scheduledCount,
          outboxCreatedOrRearmedCount: releaseResult.outboxCreatedOrRearmedCount,
          durationMs: releaseMs,
        });

        return { status: 'VALIDATED' as const, releasedCount: releaseResult.releasedCount };
      },
      {
        maxWait: 5000,
        timeout: 30000,
      },
    );

    const totalFinalizeMs = Math.round(performance.now() - tFinalize);
    log.info('media_finalization_completed', {
      mediaAssetId: params.id,
      status: result.status,
      releasedCount: result.releasedCount,
      durationMs: totalFinalizeMs,
    });

    return result;
  }

  private async processImage(
    id: string,
    workspaceId: string,
    rawKey: string,
    leaseId: string,
    generation: number,
    job?: Job<ProcessMediaJob>,
  ): Promise<MediaProcessOutcome> {
    let currentPhase: MediaFailurePhase = 'DOWNLOAD';
    try {
      const exists = await this.storage.exists(rawKey);
      if (!exists) {
        throw new Error('El archivo de imagen no se encuentra en almacenamiento.');
      }

      currentPhase = 'FINALIZE_DB';
      const updated = await this.db.$transaction(
        async (tx) => {
          const res = await tx.mediaAsset.updateMany({
            where: {
              id,
              status: 'PROCESSING',
              processingGeneration: generation,
              processingLeaseId: leaseId,
            },
            data: {
              status: 'VALIDATED',
              processingStatus: 'COMPLETED',
              processedStorageKey: rawKey,
              storageKey: rawKey,
              processingLeaseId: null,
              processingLeaseUntil: null,
              processingError: null,
            },
          });
          let releasedCount = 0;
          if (res.count === 1) {
            const releaseResult = await releasePostsForValidatedMediaBulk(tx, id);
            releasedCount = releaseResult.releasedCount;
          }
          return { count: res.count, releasedCount };
        },
        {
          maxWait: 5000,
          timeout: 30000,
        },
      );

      if (updated.count !== 1) {
        log.warn('media_stale_attempt_discarded', {
          mediaAssetId: id,
          leaseId,
          generation,
          reason: 'lease expired or superseded during image validation',
        });
        return { status: 'STALE', mediaAssetId: id };
      }

      if (updated.releasedCount > 0) {
        log.info('media_waiting_posts_released', {
          mediaAssetId: id,
          releasedCount: updated.releasedCount,
        });
      }

      return { status: 'VALIDATED', mediaAssetId: id };
    } catch (err: any) {
      await this.handleProcessingFailure(id, leaseId, generation, err, job, currentPhase);
      return { status: 'TERMINAL_FAILURE', mediaAssetId: id, phase: currentPhase };
    }
  }

  private async processVideo(
    id: string,
    workspaceId: string,
    rawKey: string,
    leaseId: string,
    generation: number,
    job?: Job<ProcessMediaJob>,
  ): Promise<MediaProcessOutcome> {
    // Unique isolated temporary directory per attempt (prevents collision across retries/processes)
    const attemptDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), `fanpage-${id}-`));
    const inputPath = path.join(attemptDir, 'input.mp4');
    const outputPath = path.join(attemptDir, 'output.mp4');
    const thumbPath = path.join(attemptDir, 'thumb.webp');

    const processedKey = `workspaces/${workspaceId}/media/${id}/processed/video.mp4`;
    const thumbKey = `workspaces/${workspaceId}/media/${id}/processed/thumb.webp`;

    const heartbeat = this.startLeaseHeartbeat(id, leaseId, generation);
    const startedAt = performance.now();
    let downloadMs = 0;
    let probeMs = 0;
    let thumbnailMs = 0;
    let encodeMs = 0;
    let uploadMs = 0;
    let currentPhase: MediaFailurePhase = 'DOWNLOAD';

    try {
      // 1. Download raw video from R2
      currentPhase = 'DOWNLOAD';
      log.info('Downloading raw video from R2', { mediaAssetId: id, rawKey });
      const tDownload = performance.now();
      await this.storage.downloadToFile(rawKey, inputPath);
      downloadMs = Math.round(performance.now() - tDownload);

      // 2. Inspect and validate via ffprobe
      currentPhase = 'PROBE';
      const tProbe = performance.now();
      const meta = await this.optimizer.validateAndExtractMetadata(inputPath);
      probeMs = Math.round(performance.now() - tProbe);

      if (!meta.valid) {
        throw new Error(meta.error || 'El archivo de vídeo no es válido o está dañado.');
      }

      // Log strategy selection
      const initialStrategy = selectVideoProcessingStrategy(meta);
      log.info('media_video_processing_strategy_selected', {
        mediaAssetId: id,
        strategy: initialStrategy,
        videoCodec: meta.videoCodec,
        audioCodec: meta.audioCodec,
        pixelFormat: meta.pixelFormat,
        width: meta.width,
        height: meta.height,
        fps: meta.fps,
      });

      const durationSec = meta.durationSec;
      const targetSec = durationSec > 1 ? durationSec * 0.5 : Math.max(0.1, durationSec * 0.5);

      // 3. Extract WebP thumbnail
      currentPhase = 'THUMBNAIL';
      const tThumb = performance.now();
      log.info('Generating WebP thumbnail', { mediaAssetId: id });
      await this.optimizer.extractWebpThumbnail(inputPath, thumbPath, targetSec);
      await this.storage.uploadFromFile(thumbKey, thumbPath, 'image/webp');
      thumbnailMs = Math.round(performance.now() - tThumb);

      // 4. Process video for production (smart remux / audio-only transcode / full transcode)
      currentPhase = 'ENCODE';
      const tEncode = performance.now();
      log.info('Processing video for production', { mediaAssetId: id, strategy: initialStrategy });
      const processResult = (this.optimizer as any).processVideoForPublication
        ? await (this.optimizer as any).processVideoForPublication(inputPath, outputPath, meta, id)
        : await (async () => {
            await this.optimizer.optimizeVideo(inputPath, outputPath);
            return {
              strategy: 'FULL_TRANSCODE' as const,
              metadata: meta,
              fallbackUsed: false,
            };
          })();
      encodeMs = Math.round(performance.now() - tEncode);

      const stats = await fs.promises.stat(outputPath);
      const inputStats = await fs.promises.stat(inputPath).catch(() => ({ size: 0 }));

      // 5. Upload optimized video to processedStorageKey, keeping rawStorageKey intact!
      currentPhase = 'UPLOAD';
      const tUpload = performance.now();
      await this.storage.uploadFromFile(processedKey, outputPath, 'video/mp4');
      uploadMs = Math.round(performance.now() - tUpload);

      const totalMs = Math.round(performance.now() - startedAt);

      log.info('media_video_processing_completed', {
        mediaAssetId: id,
        strategy: processResult.strategy,
        fallbackUsed: processResult.fallbackUsed,
        downloadMs,
        probeMs,
        thumbnailMs,
        encodeMs,
        uploadMs,
        totalMs,
        inputBytes: inputStats.size,
        outputBytes: stats.size,
        width: processResult.metadata.width ?? meta.width,
        height: processResult.metadata.height ?? meta.height,
        videoCodec: processResult.metadata.videoCodec ?? meta.videoCodec,
        audioCodec: processResult.metadata.audioCodec ?? meta.audioCodec,
      });

      // 6. PHASE 2: Finalize media in DB with independent retry loop (up to 3 attempts)
      currentPhase = 'FINALIZE_DB';
      const maxFinalizeAttempts = 3;
      let finalizeSuccess = false;
      let finalizeError: unknown = null;

      const finalMeta = processResult.metadata;
      const rawW = finalMeta.width ?? meta.width ?? null;
      const rawH = finalMeta.height ?? meta.height ?? null;
      const rot = (((finalMeta.rotation ?? meta.rotation ?? 0) % 360) + 360) % 360;
      const displayWidth = rawW && rawH && (rot === 90 || rot === 270) ? rawH : rawW;
      const displayHeight = rawW && rawH && (rot === 90 || rot === 270) ? rawW : rawH;
      const finalFps = finalMeta.fps ?? meta.fps ?? null;

      for (let attempt = 1; attempt <= maxFinalizeAttempts; attempt++) {
        try {
          const outcome = await this.finalizeProcessedVideo({
            id,
            rawKey,
            processedKey,
            thumbKey,
            leaseId,
            generation,
            sizeBytes: stats.size,
            durationSec,
            width: displayWidth,
            height: displayHeight,
            fps: finalFps,
          });

          if (outcome.status === 'STALE') {
            log.warn('media_stale_attempt_discarded', {
              mediaAssetId: id,
              leaseId,
              generation,
              reason: 'lease expired or superseded during video finalization',
            });
            return { status: 'STALE', mediaAssetId: id };
          }

          log.info('Video successfully processed and marked VALIDATED', {
            mediaAssetId: id,
            releasedCount: outcome.releasedCount,
          });
          finalizeSuccess = true;
          return { status: 'VALIDATED', mediaAssetId: id };
        } catch (err) {
          finalizeError = err;
          const retryable = isRetryableMediaFinalizationError(err);
          log.warn('media_finalization_retry', {
            mediaAssetId: id,
            attempt,
            maxFinalizeAttempts,
            retryable,
            error: err instanceof Error ? err.message : String(err),
          });

          if (!retryable || attempt === maxFinalizeAttempts) {
            break;
          }

          // Backoff: 150ms after attempt 1, 350ms after attempt 2
          const backoffMs = attempt === 1 ? 150 : 350;
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
        }
      }

      if (!finalizeSuccess) {
        log.error('media_finalization_failed', finalizeError, {
          mediaAssetId: id,
          leaseId,
          generation,
        });
        await this.handleProcessingFailure(
          id,
          leaseId,
          generation,
          finalizeError,
          job,
          'FINALIZE_DB',
        );
        return { status: 'TERMINAL_FAILURE', mediaAssetId: id, phase: 'FINALIZE_DB' };
      }

      return { status: 'VALIDATED', mediaAssetId: id };
    } catch (err: any) {
      await this.handleProcessingFailure(id, leaseId, generation, err, job, currentPhase);
      return { status: 'TERMINAL_FAILURE', mediaAssetId: id, phase: currentPhase };
    } finally {
      clearInterval(heartbeat);
      await fs.promises.rm(attemptDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
