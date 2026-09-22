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
    if (!media) throw new NotFoundException();
    if (media.status !== 'PENDING_UPLOAD' && media.status !== 'UPLOADED')
      throw new ConflictException('Media cannot be completed');
    const head = await this.storage.head(media.storageKey);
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
    return this.safe(updated);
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
