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
import { releasePostsForValidatedMedia } from '@fanpage/database';
import { logger } from '@fanpage/logger';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@fanpage/database';
import type { Job } from 'bullmq';
import type { ProcessMediaJobV1 } from '@fanpage/contracts';
import { WorkerStorage } from './storage';
import { extractWebpThumbnail, optimizeVideo, validateAndExtractMetadata } from './video-optimizer';

const log = logger.child({ context: 'MediaProcessor' });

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

    // CAS lock: only process if UPLOADED, PENDING_UPLOAD, or PROCESSING
    const locked = await this.db.mediaAsset.updateMany({
      where: {
        id: media.id,
        status: { in: ['UPLOADED', 'PENDING_UPLOAD', 'PROCESSING'] },
      },
      data: {
        status: 'PROCESSING',
        processingStatus: 'PROCESSING',
        processingError: null,
      },
    });

    if (locked.count !== 1) return;

    if (media.type === 'VIDEO') {
      await this.processVideo(media.id, workspaceId, media.rawStorageKey ?? media.storageKey, job);
    } else {
      await this.processImage(media.id, workspaceId, media.rawStorageKey ?? media.storageKey, job);
    }
  }

  private async handleProcessingFailure(id: string, err: any, job?: Job<ProcessMediaJobV1>) {
    log.error(`Failed processing media`, err, { mediaAssetId: id });
    const maxAttempts = Number(job?.opts?.attempts ?? 1);
    const attemptsMade = Number(job?.attemptsMade ?? 0);
    const willRetry = isRetryableMediaError(err) && attemptsMade + 1 < maxAttempts;

    if (willRetry) {
      // Re-queue in UPLOADED status so the next attempt can acquire CAS lock
      await this.db.mediaAsset.update({
        where: { id },
        data: {
          status: 'UPLOADED',
          processingStatus: 'QUEUED',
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

    throw err;
  }

  private async processImage(
    id: string,
    workspaceId: string,
    rawKey: string,
    job?: Job<ProcessMediaJobV1>,
  ) {
    try {
      const exists = await this.storage.exists(rawKey);
      if (!exists) {
        throw new Error('El archivo de imagen no se encuentra en almacenamiento.');
      }

      await this.db.$transaction(async (tx) => {
        await tx.mediaAsset.update({
          where: { id },
          data: {
            status: 'VALIDATED',
            processingStatus: 'COMPLETED',
            processedStorageKey: rawKey,
            storageKey: rawKey,
            processingError: null,
          },
        });
        await releasePostsForValidatedMedia(tx, id);
      });
    } catch (err: any) {
      await this.handleProcessingFailure(id, err, job);
    }
  }

  private async processVideo(
    id: string,
    workspaceId: string,
    rawKey: string,
    job?: Job<ProcessMediaJobV1>,
  ) {
    const tmpDir = os.tmpdir();
    const inputPath = path.join(tmpDir, `raw_${id}.mp4`);
    const outputPath = path.join(tmpDir, `opt_${id}.mp4`);
    const thumbPath = path.join(tmpDir, `thumb_${id}.webp`);

    const processedKey = `workspaces/${workspaceId}/media/${id}/processed/video.mp4`;
    const thumbKey = `workspaces/${workspaceId}/media/${id}/processed/thumb.webp`;

    try {
      log.info(`Downloading raw video from R2`, { mediaAssetId: id, rawKey });
      await this.storage.downloadToFile(rawKey, inputPath);

      // 1. Inspect and validate via ffprobe
      const meta = await this.optimizer.validateAndExtractMetadata(inputPath);
      if (!meta.valid) {
        throw new Error(meta.error || 'El archivo de vídeo no es válido o está dañado.');
      }

      const durationSec = meta.durationSec;
      const targetSec = durationSec > 1 ? durationSec * 0.5 : Math.max(0.1, durationSec * 0.5);

      // 2. Extract WebP thumbnail
      log.info(`Generating WebP thumbnail`, { mediaAssetId: id });
      await this.optimizer.extractWebpThumbnail(inputPath, thumbPath, targetSec);
      await this.storage.uploadFromFile(thumbKey, thumbPath, 'image/webp');

      // 3. Transcode and optimize video to MP4 (H.264 / AAC / faststart)
      log.info(`Transcoding and optimizing video for production`, { mediaAssetId: id });
      await this.optimizer.optimizeVideo(inputPath, outputPath);

      const stats = await fs.promises.stat(outputPath);
      // Upload optimized video to processedStorageKey, keeping rawStorageKey intact!
      await this.storage.uploadFromFile(processedKey, outputPath, 'video/mp4');

      await this.db.$transaction(async (tx) => {
        await tx.mediaAsset.update({
          where: { id },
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
            processingError: null,
          },
        });
        await releasePostsForValidatedMedia(tx, id);
      });

      log.info(`Video successfully processed and marked VALIDATED`, { mediaAssetId: id });
    } catch (err: any) {
      await this.handleProcessingFailure(id, err, job);
    } finally {
      await fs.promises.unlink(inputPath).catch(() => {});
      await fs.promises.unlink(outputPath).catch(() => {});
      await fs.promises.unlink(thumbPath).catch(() => {});
    }
  }
}
