import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { optimizeVideo, getVideoMetadata, extractWebpThumbnail } from './video-optimizer';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { presignMediaSchema, type PresignMediaInput } from '@fanpage/contracts';
import { PrismaService } from '../common/prisma.service';
import { OBJECT_STORAGE, type ObjectStoragePort } from '../storage/object-storage.port';
@Injectable()
export class MediaService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStoragePort,
  ) {}
  async presign(workspaceId: string, input: PresignMediaInput) {
    const parsed = presignMediaSchema.parse(input);
    const type = parsed.mimeType.startsWith('image/') ? 'IMAGE' : 'VIDEO';
    const limit = Number(
      process.env[type === 'IMAGE' ? 'MEDIA_MAX_IMAGE_BYTES' : 'MEDIA_MAX_VIDEO_BYTES'],
    );
    if (parsed.sizeBytes > limit) throw new BadRequestException('File exceeds configured limit');
    const id = `media_${randomUUID().replaceAll('-', '')}`;
    const safeExtension =
      extname(parsed.fileName)
        .toLowerCase()
        .replace(/[^.a-z0-9]/g, '')
        .slice(0, 10) || (type === 'IMAGE' ? '.jpg' : '.mp4');
    const key = `workspaces/${workspaceId}/media/${id}/${randomUUID()}${safeExtension}`;
    const asset = await this.prisma.mediaAsset.create({
      data: {
        id,
        workspaceId,
        type,
        storageBucket: process.env.OBJECT_STORAGE_BUCKET!,
        storageKey: key,
        originalName: parsed.fileName.replace(/[\\/\0]/g, '_'),
        mimeType: parsed.mimeType,
        sizeBytes: BigInt(parsed.sizeBytes),
      },
    });
    const upload = await this.storage.presignUpload(key, parsed.mimeType, parsed.sizeBytes);
    return { media: this.safe(asset), upload };
  }
  async complete(workspaceId: string, id: string) {
    const media = await this.prisma.mediaAsset.findFirst({ where: { id, workspaceId } });
    if (!media) throw new NotFoundException('Recurso no encontrado');
    if (media.status === 'VALIDATED') {
      return this.safe(media);
    }
    if (media.status !== 'PENDING_UPLOAD' && media.status !== 'UPLOADED')
      throw new ConflictException('Media cannot be completed');

    let head;
    try {
      head = await this.storage.head(media.storageKey);
    } catch (err: any) {
      console.error(`[Media Complete Error] Head check failed for ${id} (${media.storageKey}):`, err);
      throw new BadRequestException('El archivo subido aún no está disponible en almacenamiento. Inténtalo de nuevo.');
    }

    if (
      head.sizeBytes !== Number(media.sizeBytes) ||
      (head.contentType && head.contentType !== media.mimeType)
    ) {
      await this.prisma.mediaAsset.update({ where: { id }, data: { status: 'FAILED' } });
      throw new BadRequestException('Uploaded object does not match declaration');
    }
    const updated = await this.prisma.mediaAsset.update({
      where: { id },
      data: { status: 'VALIDATED', checksum: head.checksum },
    });
    if (updated.type === 'VIDEO') {
      void this.optimizeVideoAsset(updated.id, workspaceId, updated.storageKey);
    }
    return this.safe(updated);
  }
    async getUrl(workspaceId: string, id: string) {
    const value = await this.prisma.mediaAsset.findFirst({ where: { id, workspaceId } });
    if (!value) throw new NotFoundException();
    const url = await this.storage.presignDownload(value.storageKey, 3600);
    return { url, type: value.type, mimeType: value.mimeType };
  }
async get(workspaceId: string, id: string) {
    const value = await this.prisma.mediaAsset.findFirst({ where: { id, workspaceId } });
    if (!value) throw new NotFoundException();
    return this.safe(value);
  }
  async remove(workspaceId: string, id: string) {
    const value = await this.prisma.mediaAsset.findFirst({
      where: { id, workspaceId },
      include: { _count: { select: { posts: true } } },
    });
    if (!value) throw new NotFoundException();
    if (value._count.posts) throw new ConflictException('Media is used by a post');
    await this.storage.delete(value.storageKey);
    await this.prisma.mediaAsset.update({ where: { id }, data: { status: 'DELETED' } });
    return { ok: true };
  }
  private async optimizeVideoAsset(id: string, workspaceId: string, storageKey: string) {
    const tmpDir = os.tmpdir();
    const inputPath = path.join(tmpDir, `raw_${id}.mp4`);
    const outputPath = path.join(tmpDir, `opt_${id}.mp4`);
    const thumbPath = path.join(tmpDir, `thumb_${id}.webp`);
    const thumbStorageKey = `${storageKey}_thumb.webp`;

    try {
      console.log(`[Video Processing] Downloading video ${id} from R2...`);
      await this.storage.downloadToFile(storageKey, inputPath);

      // 1. Extract metadata and calculate 50% timestamp
      const meta = await getVideoMetadata(inputPath);
      const durationSec = meta.durationSec;
      const targetSec = durationSec > 1 ? durationSec * 0.5 : Math.max(0.1, durationSec * 0.5);

      console.log(
        `[Video Thumbnail] Extracting WebP thumbnail at 50% (${targetSec.toFixed(1)}s of ${durationSec.toFixed(1)}s) for ${id}...`,
      );
      await extractWebpThumbnail(inputPath, thumbPath, targetSec);

      // Upload WebP thumbnail to R2
      await this.storage.uploadFromFile(thumbStorageKey, thumbPath, 'image/webp');
      console.log(`[Video Thumbnail] Uploaded WebP thumbnail to R2: ${thumbStorageKey}`);

      // 2. Compress video to MP4 (H.264 / AAC / faststart)
      console.log(`[Video Optimizer] Compressing video ${id} for minimal R2 storage and fast Facebook ingestion...`);
      await optimizeVideo(inputPath, outputPath);

      const stats = await fs.promises.stat(outputPath);
      const original = await this.prisma.mediaAsset.findUnique({ where: { id }, select: { sizeBytes: true } });
      const origSize = Number(original?.sizeBytes ?? 0);

      const updateData: any = {
        durationMs: durationSec > 0 ? Math.round(durationSec * 1000) : undefined,
        width: meta.width ?? undefined,
        height: meta.height ?? undefined,
      };

      if (stats.size > 0 && (origSize === 0 || stats.size < origSize)) {
        await this.storage.uploadFromFile(storageKey, outputPath, 'video/mp4');
        updateData.sizeBytes = BigInt(stats.size);
        updateData.mimeType = 'video/mp4';
        await this.prisma.mediaAsset.update({
          where: { id },
          data: updateData,
        });
        const savedPercent = origSize > 0 ? (((origSize - stats.size) / origSize) * 100).toFixed(1) : 'N/A';
        console.log(`[Video Optimizer] Media ${id} optimized: ${origSize} -> ${stats.size} bytes (${savedPercent}% saved in R2)`);
      } else {
        await this.prisma.mediaAsset.update({
          where: { id },
          data: updateData,
        });
        console.log(`[Video Optimizer] Media ${id} kept original size (${origSize} bytes)`);
      }
    } catch (err) {
      console.error(`[Video Processing Error] Notice for ${id}:`, err);
    } finally {
      await fs.promises.unlink(inputPath).catch(() => {});
      await fs.promises.unlink(outputPath).catch(() => {});
      await fs.promises.unlink(thumbPath).catch(() => {});
    }
  }

private safe(value: any) {
    return {
      id: value.id,
      type: value.type,
      status: value.status,
      originalName: value.originalName,
      mimeType: value.mimeType,
      sizeBytes: Number(value.sizeBytes),
      width: value.width,
      height: value.height,
      durationMs: value.durationMs,
      createdAt: value.createdAt,
    };
  }
}
