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
      await this.processVideo(media.id, workspaceId, media.rawStorageKey ?? media.storageKey);
    } else {
      await this.processImage(media.id, workspaceId, media.rawStorageKey ?? media.storageKey);
    }
  }

  private async processImage(id: string, workspaceId: string, rawKey: string) {
    try {
      const exists = await this.storage.exists(rawKey);
      if (!exists) {
        throw new Error('El archivo de imagen no se encuentra en almacenamiento.');
      }

      await this.db.mediaAsset.update({
        where: { id },
        data: {
          status: 'VALIDATED',
          processingStatus: 'COMPLETED',
          processedStorageKey: rawKey,
          storageKey: rawKey,
          processingError: null,
        },
      });
    } catch (err: any) {
      await this.db.mediaAsset.update({
        where: { id },
        data: {
          status: 'FAILED',
          processingStatus: 'FAILED',
          processingError: err.message,
        },
      });
      throw err;
    }
  }

  private async processVideo(id: string, workspaceId: string, rawKey: string) {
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

      await this.db.mediaAsset.update({
        where: { id },
        data: {
          status: 'VALIDATED',
          processingStatus: 'COMPLETED',
          rawStorageKey: rawKey,
          processedStorageKey: processedKey,
          thumbnailStorageKey: thumbKey,
          storageKey: processedKey, // Legacy pointer points to processed video
          sizeBytes: BigInt(stats.size),
          mimeType: 'video/mp4',
          durationMs: durationSec > 0 ? Math.round(durationSec * 1000) : null,
          width: meta.width ?? null,
          height: meta.height ?? null,
          processingError: null,
        },
      });

      log.info(`Video successfully processed and marked VALIDATED`, { mediaAssetId: id });
    } catch (err: any) {
      log.error(`Failed processing media`, err, { mediaAssetId: id });
      await this.db.mediaAsset.update({
        where: { id },
        data: {
          status: 'FAILED',
          processingStatus: 'FAILED',
          processingError: err.message,
        },
      });
      throw err;
    } finally {
      await fs.promises.unlink(inputPath).catch(() => {});
      await fs.promises.unlink(outputPath).catch(() => {});
      await fs.promises.unlink(thumbPath).catch(() => {});
    }
  }
}
