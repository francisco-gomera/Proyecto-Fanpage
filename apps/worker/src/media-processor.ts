import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@fanpage/database';
import { releasePostsForValidatedMedia } from '@fanpage/database';
import { logger } from '@fanpage/logger';
import type { Job } from 'bullmq';
import type { ProcessMediaJobV1 } from '@fanpage/contracts';
import { WorkerStorage } from './storage';
import { extractWebpThumbnail, optimizeVideo, validateAndExtractMetadata } from './video-optimizer';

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
    },
  ) {}

  async process(job: Job<ProcessMediaJobV1>) {
    const { mediaAssetId, workspaceId } = job.data;
    const media = await this.db.mediaAsset.findFirst({
      where: { id: mediaAssetId, workspaceId },
    });

    if (!media || media.status === 'DELETED') return;

    const leaseId = randomUUID();
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + 10 * 60_000); // 10 minutes lease

    // CAS lock with lease: only acquire if UPLOADED or if PROCESSING with an expired lease
    const locked = await this.db.mediaAsset.updateMany({
      where: {
        id: media.id,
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

    if (media.type === 'VIDEO') {
      await this.processVideo(
        media.id,
        workspaceId,
        media.rawStorageKey ?? media.storageKey,
        leaseId,
        job,
      );
    } else {
      await this.processImage(
        media.id,
        workspaceId,
        media.rawStorageKey ?? media.storageKey,
        leaseId,
        job,
      );
    }
  }

  private async handleProcessingFailure(id: string, err: any, job?: Job<ProcessMediaJobV1>) {
    log.error('Failed processing media', err, { mediaAssetId: id });
    const maxAttempts = Number(job?.opts?.attempts ?? 1);
    const attemptsMade = Number(job?.attemptsMade ?? 0);
    const willRetry = isRetryableMediaError(err) && attemptsMade + 1 < maxAttempts;

    if (willRetry) {
      // Re-queue in UPLOADED status so the next attempt can acquire CAS lock with a new lease
      await this.db.mediaAsset.update({
        where: { id },
        data: {
          status: 'UPLOADED',
          processingStatus: 'QUEUED',
          processingLeaseId: null,
          processingLeaseUntil: null,
          processingError: err.message,
        },
      });
      throw err;
    }

    // Terminal failure: mark FAILED and fail any waiting posts atomically
    await this.db.$transaction(async (tx) => {
      await tx.mediaAsset.update({
        where: { id },
        data: {
          status: 'FAILED',
          processingStatus: 'FAILED',
          processingLeaseId: null,
          processingLeaseUntil: null,
          processingError: err.message,
        },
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

  private async processImage(
    id: string,
    workspaceId: string,
    rawKey: string,
    leaseId: string,
    job?: Job<ProcessMediaJobV1>,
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
        if (res.count === 1) {
          await releasePostsForValidatedMedia(tx, id);
        }
        return res;
      });

      if (updated.count !== 1) {
        log.warn('Discarding stale image processing attempt: lease expired or superseded', {
          mediaAssetId: id,
          leaseId,
        });
      }
    } catch (err: any) {
      await this.handleProcessingFailure(id, err, job);
    }
  }

  private async processVideo(
    id: string,
    workspaceId: string,
    rawKey: string,
    leaseId: string,
    job?: Job<ProcessMediaJobV1>,
  ) {
    // Unique isolated temporary directory per attempt (prevents collision across retries/processes)
    const attemptDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), `fanpage-${id}-`));
    const inputPath = path.join(attemptDir, 'input.mp4');
    const outputPath = path.join(attemptDir, 'output.mp4');
    const thumbPath = path.join(attemptDir, 'thumb.webp');

    const processedKey = `workspaces/${workspaceId}/media/${id}/processed/video.mp4`;
    const thumbKey = `workspaces/${workspaceId}/media/${id}/processed/thumb.webp`;

    try {
      log.info('Downloading raw video from R2', { mediaAssetId: id, rawKey });
      await this.storage.downloadToFile(rawKey, inputPath);

      // 1. Inspect and validate via ffprobe
      const meta = await this.optimizer.validateAndExtractMetadata(inputPath);
      if (!meta.valid) {
        throw new Error(meta.error || 'El archivo de vídeo no es válido o está dañado.');
      }

      const durationSec = meta.durationSec;
      const targetSec = durationSec > 1 ? durationSec * 0.5 : Math.max(0.1, durationSec * 0.5);

      // 2. Extract WebP thumbnail
      log.info('Generating WebP thumbnail', { mediaAssetId: id });
      await this.optimizer.extractWebpThumbnail(inputPath, thumbPath, targetSec);
      await this.storage.uploadFromFile(thumbKey, thumbPath, 'image/webp');

      // 3. Transcode and optimize video to MP4 (H.264 / AAC / faststart)
      log.info('Transcoding and optimizing video for production', { mediaAssetId: id });
      await this.optimizer.optimizeVideo(inputPath, outputPath);

      const stats = await fs.promises.stat(outputPath);
      // Upload optimized video to processedStorageKey, keeping rawStorageKey intact!
      await this.storage.uploadFromFile(processedKey, outputPath, 'video/mp4');

      const updated = await this.db.$transaction(async (tx) => {
        const res = await tx.mediaAsset.updateMany({
          where: {
            id,
            status: 'PROCESSING',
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
        if (res.count === 1) {
          await releasePostsForValidatedMedia(tx, id);
        }
        return res;
      });

      if (updated.count !== 1) {
        log.warn('Discarding stale media processing attempt: lease expired or superseded', {
          mediaAssetId: id,
          leaseId,
        });
        return;
      }

      log.info('Video successfully processed and marked VALIDATED', { mediaAssetId: id });
    } catch (err: any) {
      await this.handleProcessingFailure(id, err, job);
    } finally {
      await fs.promises.rm(attemptDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
