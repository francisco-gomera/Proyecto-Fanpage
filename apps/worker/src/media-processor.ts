import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@fanpage/database';
import { releasePostsForValidatedMedia } from '@fanpage/database';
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

function isRetryableMediaError(err: any): boolean {
  if (!err) return false;
  const msg = (err.message || '').toLowerCase();
  const code = (err.code || '').toUpperCase();
  if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND'].includes(code)) return true;
  if (msg.includes('network') || msg.includes('timeout') || msg.includes('socket')) return true;
  if (msg.includes('500') || msg.includes('502') || msg.includes('503') || msg.includes('504'))
    return true;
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

  async process(job: Job<ProcessMediaJob>) {
    const { mediaAssetId, workspaceId } = job.data;
    const jobGeneration = 'generation' in job.data ? job.data.generation : undefined;

    const media = await this.db.mediaAsset.findFirst({
      where: { id: mediaAssetId, workspaceId },
    });

    if (!media || media.status === 'DELETED') return;

    if (jobGeneration !== undefined && media.processingGeneration !== jobGeneration) {
      log.info('media_stale_generation_discarded', {
        mediaAssetId,
        jobGeneration,
        currentGeneration: media.processingGeneration,
      });
      return;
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

    if (locked.count !== 1) return;

    log.info('media_lease_acquired', { mediaAssetId: media.id, leaseId, generation });

    if (media.type === 'VIDEO') {
      await this.processVideo(
        media.id,
        workspaceId,
        media.rawStorageKey ?? media.storageKey,
        leaseId,
        generation,
        job,
      );
    } else {
      await this.processImage(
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
  ) {
    const safeMessage = err instanceof Error ? err.message : String(err);
    const errCode = (
      err && typeof err === 'object' && 'code' in err ? String(err.code) : ''
    ).toUpperCase();
    if (errCode === 'FFMPEG_TIMEOUT') {
      log.error('media_processing_timeout', { mediaAssetId: id, leaseId });
    }
    log.error('Failed processing media', err, { mediaAssetId: id, leaseId, generation });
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

  private async processImage(
    id: string,
    workspaceId: string,
    rawKey: string,
    leaseId: string,
    generation: number,
    job?: Job<ProcessMediaJob>,
  ) {
    try {
      const exists = await this.storage.exists(rawKey);
      if (!exists) {
        throw new Error('El archivo de imagen no se encuentra en almacenamiento.');
      }

      const updated = await this.db.$transaction(async (tx) => {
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
          releasedCount = await releasePostsForValidatedMedia(tx, id);
        }
        return { count: res.count, releasedCount };
      });

      if (updated.count !== 1) {
        log.warn('media_stale_attempt_discarded', {
          mediaAssetId: id,
          leaseId,
          generation,
          reason: 'lease expired or superseded during image validation',
        });
        return;
      }

      if (updated.releasedCount > 0) {
        log.info('media_waiting_posts_released', {
          mediaAssetId: id,
          releasedCount: updated.releasedCount,
        });
      }
    } catch (err: any) {
      await this.handleProcessingFailure(id, leaseId, generation, err, job);
    }
  }

  private async processVideo(
    id: string,
    workspaceId: string,
    rawKey: string,
    leaseId: string,
    generation: number,
    job?: Job<ProcessMediaJob>,
  ) {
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

    try {
      log.info('Downloading raw video from R2', { mediaAssetId: id, rawKey });
      const tDownload = performance.now();
      await this.storage.downloadToFile(rawKey, inputPath);
      downloadMs = Math.round(performance.now() - tDownload);

      // 1. Inspect and validate via ffprobe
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

      // 2. Extract WebP thumbnail
      const tThumb = performance.now();
      log.info('Generating WebP thumbnail', { mediaAssetId: id });
      await this.optimizer.extractWebpThumbnail(inputPath, thumbPath, targetSec);
      await this.storage.uploadFromFile(thumbKey, thumbPath, 'image/webp');
      thumbnailMs = Math.round(performance.now() - tThumb);

      // 3. Process video for production (smart remux / audio-only transcode / full transcode)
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

      // Upload optimized video to processedStorageKey, keeping rawStorageKey intact!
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

      const updated = await this.db.$transaction(async (tx) => {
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
            rawStorageKey: rawKey,
            processedStorageKey: processedKey,
            thumbnailStorageKey: thumbKey,
            storageKey: processedKey,
            sizeBytes: BigInt(stats.size),
            mimeType: 'video/mp4',
            durationMs: durationSec > 0 ? Math.round(durationSec * 1000) : null,
            width: meta.width ?? null,
            height: meta.height ?? null,
            processingLeaseId: null,
            processingLeaseUntil: null,
            processingError: null,
          },
        });
        let releasedCount = 0;
        if (res.count === 1) {
          releasedCount = await releasePostsForValidatedMedia(tx, id);
        }
        return { count: res.count, releasedCount };
      });

      if (updated.count !== 1) {
        log.warn('media_stale_attempt_discarded', {
          mediaAssetId: id,
          leaseId,
          generation,
          reason: 'lease expired or superseded during video validation',
        });
        return;
      }

      if (updated.releasedCount > 0) {
        log.info('media_waiting_posts_released', {
          mediaAssetId: id,
          releasedCount: updated.releasedCount,
        });
      }

      log.info('Video successfully processed and marked VALIDATED', { mediaAssetId: id });
    } catch (err: any) {
      await this.handleProcessingFailure(id, leaseId, generation, err, job);
    } finally {
      clearInterval(heartbeat);
      await fs.promises.rm(attemptDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
