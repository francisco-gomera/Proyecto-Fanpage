import { logger } from '@fanpage/logger';
import { OutboxService } from '../outbox/outbox.service';
import {
  BadRequestException,
  Optional,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { presignMediaSchema, type PresignMediaInput } from '@fanpage/contracts';
import { PrismaService } from '../common/prisma.service';
import { releasePostsForValidatedMedia, ensureOutboxEvent } from '@fanpage/database';
import { outboxKeys } from '@fanpage/contracts';
import { OBJECT_STORAGE, type ObjectStoragePort } from '../storage/object-storage.port';
import { extractVideoMetadataFromUrl } from './video-metadata';

@Injectable()
export class MediaService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStoragePort,
    @Optional() @Inject(OutboxService) private readonly outbox?: OutboxService,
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

    // Separate storage keys for raw, processed, and thumbnail (P0.9)
    const rawStorageKey = `workspaces/${workspaceId}/media/${id}/raw/source${safeExtension}`;
    const processedStorageKey = `workspaces/${workspaceId}/media/${id}/processed/${
      type === 'IMAGE' ? 'image' + safeExtension : 'video.mp4'
    }`;
    const thumbnailStorageKey =
      type === 'VIDEO' ? `workspaces/${workspaceId}/media/${id}/processed/thumb.webp` : null;

    const asset = await this.prisma.mediaAsset.create({
      data: {
        id,
        workspaceId,
        type,
        status: 'PENDING_UPLOAD',
        processingStatus: 'PENDING_UPLOAD',
        storageBucket: process.env.OBJECT_STORAGE_BUCKET!,
        storageKey: rawStorageKey,
        rawStorageKey,
        processedStorageKey,
        thumbnailStorageKey,
        originalName: parsed.fileName.replaceAll('\0', '').replace(/[/\\]/g, '_'),
        mimeType: parsed.mimeType,
        sizeBytes: BigInt(parsed.sizeBytes),
      },
    });

    const upload = await this.storage.presignUpload(
      rawStorageKey,
      parsed.mimeType,
      parsed.sizeBytes,
    );
    return { media: this.safe(asset), upload };
  }

  async complete(workspaceId: string, id: string) {
    const media = await this.prisma.mediaAsset.findFirst({ where: { id, workspaceId } });
    if (!media) throw new NotFoundException('Recurso no encontrado');
    if (media.status === 'VALIDATED') {
      return this.safe(media);
    }
    if (media.status !== 'PENDING_UPLOAD' && media.status !== 'UPLOADED') {
      throw new ConflictException('Media cannot be completed in current state');
    }

    const checkKey = media.rawStorageKey ?? media.storageKey;
    let head;
    try {
      head = await this.storage.head(checkKey);
    } catch (err: any) {
      logger.error('Head check failed for media', err, {
        context: 'MediaService',
        mediaAssetId: id,
        checkKey,
      });
      throw new BadRequestException(
        'El archivo subido aún no está disponible en almacenamiento. Inténtalo de nuevo.',
      );
    }

    if (head.sizeBytes !== Number(media.sizeBytes)) {
      await this.prisma.mediaAsset.update({
        where: { id },
        data: {
          status: 'FAILED',
          processingStatus: 'FAILED',
          processingError: 'Tamaño de archivo no coincide',
        },
      });
      throw new BadRequestException('Uploaded object does not match declaration');
    }

    if (media.type === 'IMAGE') {
      // Images marked VALIDATED and release any waiting posts atomically in same transaction
      const updated = await this.prisma.$transaction(async (tx) => {
        const asset = await tx.mediaAsset.update({
          where: { id },
          data: {
            status: 'VALIDATED',
            processingStatus: 'COMPLETED',
            processedStorageKey: checkKey,
            checksum: head.checksum,
          },
        });
        await releasePostsForValidatedMedia(tx, id);
        return asset;
      });
      return this.safe(updated);
    }

    // Best-effort metadata extraction for videos (needed for early Reel validation)
    let probedMeta: {
      width: number | null;
      height: number | null;
      durationMs: number | null;
      fps: number | null;
    } | null = null;
    if (typeof this.storage.presignDownload === 'function') {
      try {
        const probeUrl = await this.storage.presignDownload(checkKey, 300);
        probedMeta = await extractVideoMetadataFromUrl(probeUrl);
      } catch {
        probedMeta = null;
      }
    }

    // Videos: move to UPLOADED status and delegate solely via Transactional Outbox
    const updated = await this.prisma.$transaction(async (tx) => {
      const asset = await tx.mediaAsset.update({
        where: { id },
        data: {
          status: 'UPLOADED',
          processingStatus: 'QUEUED',
          processingGeneration: {
            increment: 1,
          },
          processingQueuedAt: new Date(),
          checksum: head.checksum,
          ...(probedMeta
            ? {
                width: probedMeta.width ?? media.width,
                height: probedMeta.height ?? media.height,
                durationMs: probedMeta.durationMs ?? media.durationMs,
                fps: probedMeta.fps ?? media.fps,
              }
            : {}),
        },
      });

      const generation = asset.processingGeneration;

      await ensureOutboxEvent(tx, {
        dedupeKey: outboxKeys.mediaProcess(id, generation),
        eventType: 'MEDIA_PROCESS',
        aggregateType: 'MediaAsset',
        aggregateId: id,
        payload: {
          mediaAssetId: id,
          workspaceId,
          generation,
        },
        scheduledFor: new Date(),
      });

      return asset;
    });

    this.outbox?.notifyRelay();
    return this.safe(updated);
  }

  async getUrl(workspaceId: string, id: string) {
    const value = await this.prisma.mediaAsset.findFirst({ where: { id, workspaceId } });
    if (!value) throw new NotFoundException();
    const activeKey = value.processedStorageKey ?? value.storageKey;
    const url = await this.storage.presignDownload(activeKey, 3600);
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

    if (value.rawStorageKey) await this.storage.delete(value.rawStorageKey).catch(() => {});
    if (value.processedStorageKey)
      await this.storage.delete(value.processedStorageKey).catch(() => {});
    if (value.thumbnailStorageKey)
      await this.storage.delete(value.thumbnailStorageKey).catch(() => {});

    await this.prisma.mediaAsset.update({ where: { id }, data: { status: 'DELETED' } });
    return { ok: true };
  }

  private safe(asset: {
    id: string;
    type: string;
    status: string;
    originalName: string;
    mimeType: string;
    sizeBytes: bigint;
    width?: number | null;
    height?: number | null;
    durationMs?: number | null;
    fps?: number | null;
    processingStatus?: string | null;
    processingError?: string | null;
    processingGeneration?: number;
  }) {
    return {
      id: asset.id,
      type: asset.type,
      status: asset.status,
      processingStatus: asset.processingStatus,
      processingError: asset.processingError,
      processingGeneration: asset.processingGeneration,
      originalName: asset.originalName,
      mimeType: asset.mimeType,
      sizeBytes: Number(asset.sizeBytes),
      width: asset.width ?? null,
      height: asset.height ?? null,
      durationMs: asset.durationMs ?? null,
      fps: asset.fps ?? null,
    };
  }
}
