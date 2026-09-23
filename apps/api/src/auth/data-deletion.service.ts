import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../common/prisma.service';
import { OBJECT_STORAGE, type ObjectStoragePort } from '../storage/object-storage.port';
import { SchedulingService } from '../scheduling/scheduling.service';

export interface DataDeletionResult {
  url: string;
  confirmation_code: string;
}

@Injectable()
export class DataDeletionService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStoragePort,
    @Optional() @Inject(SchedulingService) private readonly scheduling?: SchedulingService,
  ) {}

  verifySignedRequest(signedRequest: string): { userId: string } {
    const [encodedSignature, encodedPayload] = (signedRequest ?? '').split('.');
    if (!encodedSignature || !encodedPayload) {
      throw new UnauthorizedException('Invalid signed request: malformed structure');
    }

    const appSecret = process.env.META_APP_SECRET;
    if (!appSecret) {
      throw new UnauthorizedException('Missing META_APP_SECRET configuration');
    }

    const expected = createHmac('sha256', appSecret).update(encodedPayload).digest();
    const actual = Buffer.from(encodedSignature, 'base64url');

    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new UnauthorizedException('Invalid signed request: signature mismatch');
    }

    let payload: { user_id?: string; algorithm?: string };
    try {
      payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    } catch {
      throw new UnauthorizedException('Invalid signed request: unparseable payload');
    }

    if (payload.algorithm?.toUpperCase() !== 'HMAC-SHA256' || !payload.user_id) {
      throw new UnauthorizedException(
        'Invalid signed request: invalid algorithm or missing user_id',
      );
    }

    return { userId: payload.user_id };
  }

  async processDeletion(metaUserId: string): Promise<DataDeletionResult> {
    const confirmationCode = randomBytes(18).toString('base64url');
    const metaUserIdHash = createHash('sha256').update(metaUserId).digest('hex');

    const connection = await this.prisma.metaConnection.findFirst({
      where: { metaUserId },
      include: {
        user: {
          include: {
            memberships: true,
          },
        },
      },
    });

    if (connection) {
      const user = connection.user;
      const workspaceIds = user.memberships.map((m) => m.workspaceId);

      for (const workspaceId of workspaceIds) {
        const memberCount = await this.prisma.workspaceMember.count({
          where: { workspaceId },
        });

        if (memberCount > 1) {
          // SHARED WORKSPACE SAFEGUARD (P0):
          // Other members exist. DO NOT delete the shared workspace, posts, or media.
          // Only remove this user's membership and disconnect pages associated with this user.
          await this.prisma.workspaceMember.deleteMany({
            where: { workspaceId, userId: user.id },
          });
          await this.prisma.facebookPage.updateMany({
            where: { workspaceId, metaConnectionId: connection.id },
            data: { accessStatus: 'ACCESS_LOST' },
          });
        } else {
          // SOLE-MEMBER WORKSPACE:
          // User is the only member, so safely purge all media assets, storage keys, and posts.
          const media = await this.prisma.mediaAsset.findMany({
            where: { workspaceId },
            select: {
              id: true,
              storageKey: true,
              rawStorageKey: true,
              processedStorageKey: true,
              thumbnailStorageKey: true,
            },
          });

          // 1. Collect all distinct R2 storage keys
          const storageKeys = new Set<string>();
          for (const m of media) {
            if (m.storageKey) storageKeys.add(m.storageKey);
            if (m.rawStorageKey) storageKeys.add(m.rawStorageKey);
            if (m.processedStorageKey) storageKeys.add(m.processedStorageKey);
            if (m.thumbnailStorageKey) storageKeys.add(m.thumbnailStorageKey);
          }

          // 2. Delete all physical files from R2
          await Promise.allSettled(
            Array.from(storageKeys).map((key) => this.storage.delete(key).catch(() => {})),
          );

          // 3. Cancel any queued or delayed BullMQ jobs
          const posts = await this.prisma.scheduledPost.findMany({
            where: { workspaceId },
            select: { id: true, revision: true },
          });
          if (this.scheduling) {
            for (const post of posts) {
              await this.scheduling.cancel(post.id, post.revision).catch(() => {});
            }
          }

          // 4. Atomic cascade delete of sole-member workspace
          const mediaIds = media.map((m) => m.id);
          const postIds = posts.map((p) => p.id);

          await this.prisma.$transaction(async (tx) => {
            // Delete outbox events associated with these posts and media assets
            if (postIds.length > 0 || mediaIds.length > 0) {
              await tx.outboxEvent.deleteMany({
                where: {
                  OR: [
                    { aggregateType: 'ScheduledPost', aggregateId: { in: postIds } },
                    { aggregateType: 'MediaAsset', aggregateId: { in: mediaIds } },
                  ],
                },
              });
            }

            if (postIds.length > 0) {
              await tx.publicationAttempt.deleteMany({
                where: { scheduledPostId: { in: postIds } },
              });
            }
            await tx.scheduledPost.deleteMany({ where: { workspaceId } });
            await tx.pageSyncRun.deleteMany({
              where: { metaConnectionId: connection.id },
            });
            await tx.facebookPage.deleteMany({ where: { workspaceId } });
            await tx.mediaAsset.deleteMany({ where: { workspaceId } });
            await tx.auditEvent.deleteMany({ where: { workspaceId } });
            await tx.workspaceMember.deleteMany({ where: { workspaceId } });
            await tx.workspace.delete({ where: { id: workspaceId } });
          });
        }
      }

      // Delete the user and all personal credentials
      await this.prisma.$transaction(async (tx) => {
        await tx.metaConnection.deleteMany({ where: { userId: user.id } });
        await tx.session.deleteMany({ where: { userId: user.id } });
        await tx.authIdentity.deleteMany({ where: { userId: user.id } });
        await tx.user.delete({ where: { id: user.id } });
      });
    }

    // Record the completed deletion request for compliance verification
    await this.prisma.dataDeletionRequest.create({
      data: {
        confirmationCode,
        metaUserIdHash,
        status: 'COMPLETED',
        completedAt: new Date(),
      },
    });

    const webUrl = process.env.WEB_URL || 'http://localhost:3000';
    return {
      url: `${webUrl}/data-deletion/${confirmationCode}`,
      confirmation_code: confirmationCode,
    };
  }

  async getStatus(code: string) {
    const request = await this.prisma.dataDeletionRequest.findUnique({
      where: { confirmationCode: code },
      select: { status: true, requestedAt: true, completedAt: true },
    });
    if (!request) throw new NotFoundException('Data deletion request not found');
    return request;
  }
}
