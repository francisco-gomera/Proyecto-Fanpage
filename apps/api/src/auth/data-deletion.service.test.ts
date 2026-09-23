import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { UnauthorizedException, NotFoundException } from '@nestjs/common';
import { DataDeletionService } from './data-deletion.service';

describe('DataDeletionService (Fase 7 - Meta Data Deletion & Storage Purge)', () => {
  const secret = 'meta-test-secret-12345';
  let prisma: any;
  let storage: any;
  let scheduling: any;
  let service: DataDeletionService;

  beforeEach(() => {
    process.env.META_APP_SECRET = secret;
    process.env.WEB_URL = 'https://app.fanpage.test';

    prisma = {
      metaConnection: {
        findFirst: vi.fn(),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      workspaceMember: {
        count: vi.fn(),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      facebookPage: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      mediaAsset: {
        findMany: vi.fn().mockResolvedValue([]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      scheduledPost: {
        findMany: vi.fn().mockResolvedValue([]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      publicationAttempt: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      pageSyncRun: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      auditEvent: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      workspace: {
        delete: vi.fn().mockResolvedValue({}),
      },
      session: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      authIdentity: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      user: {
        delete: vi.fn().mockResolvedValue({}),
      },
      outboxEvent: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      dataDeletionRequest: {
        create: vi.fn().mockResolvedValue({ id: 'ddr-1' }),
        findUnique: vi.fn(),
      },
      $transaction: vi.fn().mockImplementation((fn) => fn(prisma)),
    };

    storage = {
      delete: vi.fn().mockResolvedValue(undefined),
    };

    scheduling = {
      cancel: vi.fn().mockResolvedValue(undefined),
    };

    service = new DataDeletionService(prisma, storage, scheduling);
  });

  function createSignedRequest(payload: object, appSecret = secret): string {
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = createHmac('sha256', appSecret).update(encodedPayload).digest();
    const encodedSig = signature.toString('base64url');
    return `${encodedSig}.${encodedPayload}`;
  }

  describe('verifySignedRequest', () => {
    it('successfully extracts user_id from valid HMAC-SHA256 signed request', () => {
      const signedRequest = createSignedRequest({
        user_id: 'meta-user-999',
        algorithm: 'HMAC-SHA256',
        issued_at: 1727000000,
      });

      const res = service.verifySignedRequest(signedRequest);
      expect(res.userId).toBe('meta-user-999');
    });

    it('rejects tampered signature', () => {
      const signedRequest = createSignedRequest(
        { user_id: 'meta-user-999', algorithm: 'HMAC-SHA256' },
        'wrong-secret',
      );
      expect(() => service.verifySignedRequest(signedRequest)).toThrow(UnauthorizedException);
    });

    it('rejects missing user_id or invalid algorithm', () => {
      const signedRequest = createSignedRequest({ algorithm: 'PLAINTEXT' });
      expect(() => service.verifySignedRequest(signedRequest)).toThrow(UnauthorizedException);
    });
  });

  describe('processDeletion safeguards and storage purge', () => {
    it('safeguards shared workspaces with multiple members (does not delete workspace or posts)', async () => {
      prisma.metaConnection.findFirst.mockResolvedValue({
        id: 'conn-1',
        metaUserId: 'meta-user-1',
        userId: 'user-1',
        user: {
          id: 'user-1',
          memberships: [{ workspaceId: 'shared-ws-1' }],
        },
      });

      // 2 members exist in this workspace!
      prisma.workspaceMember.count.mockResolvedValue(2);

      const result = await service.processDeletion('meta-user-1');

      expect(result.confirmation_code).toBeDefined();
      expect(result.url).toContain('/data-deletion/');

      // Must NOT delete the shared workspace
      expect(prisma.workspace.delete).not.toHaveBeenCalled();
      expect(prisma.scheduledPost.deleteMany).not.toHaveBeenCalled();
      expect(prisma.mediaAsset.deleteMany).not.toHaveBeenCalled();

      // Only deletes user membership and disconnects user pages
      expect(prisma.workspaceMember.deleteMany).toHaveBeenCalledWith({
        where: { workspaceId: 'shared-ws-1', userId: 'user-1' },
      });
      expect(prisma.facebookPage.updateMany).toHaveBeenCalledWith({
        where: { workspaceId: 'shared-ws-1', metaConnectionId: 'conn-1' },
        data: { accessStatus: 'ACCESS_LOST' },
      });

      // User account itself is deleted
      expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'user-1' } });
    });

    it('purges all R2 storage keys (raw, processed, thumbnail) and cancels BullMQ jobs for sole-member workspace', async () => {
      prisma.metaConnection.findFirst.mockResolvedValue({
        id: 'conn-2',
        metaUserId: 'meta-user-2',
        userId: 'user-2',
        user: {
          id: 'user-2',
          memberships: [{ workspaceId: 'personal-ws-1' }],
        },
      });

      // Only 1 member
      prisma.workspaceMember.count.mockResolvedValue(1);

      prisma.mediaAsset.findMany.mockResolvedValue([
        {
          id: 'media-1',
          storageKey: 'workspaces/personal-ws-1/media/media-1/raw/video.mp4',
          rawStorageKey: 'workspaces/personal-ws-1/media/media-1/raw/video.mp4',
          processedStorageKey: 'workspaces/personal-ws-1/media/media-1/processed/video.mp4',
          thumbnailStorageKey: 'workspaces/personal-ws-1/media/media-1/thumbnails/thumb.webp',
        },
      ]);

      prisma.scheduledPost.findMany.mockResolvedValue([{ id: 'post-10', revision: 2 }]);

      const result = await service.processDeletion('meta-user-2');

      expect(result.confirmation_code).toBeDefined();

      // Verify all 3 distinct keys are purged from R2
      expect(storage.delete).toHaveBeenCalledWith(
        'workspaces/personal-ws-1/media/media-1/raw/video.mp4',
      );
      expect(storage.delete).toHaveBeenCalledWith(
        'workspaces/personal-ws-1/media/media-1/processed/video.mp4',
      );
      expect(storage.delete).toHaveBeenCalledWith(
        'workspaces/personal-ws-1/media/media-1/thumbnails/thumb.webp',
      );

      // Verify BullMQ job cancelled
      expect(scheduling.cancel).toHaveBeenCalledWith('post-10', 2);

      // Verify outbox events deleted
      expect(prisma.outboxEvent.deleteMany).toHaveBeenCalledWith({
        where: {
          OR: [
            { aggregateType: 'ScheduledPost', aggregateId: { in: ['post-10'] } },
            { aggregateType: 'MediaAsset', aggregateId: { in: ['media-1'] } },
          ],
        },
      });

      // Verify workspace and all assets deleted
      expect(prisma.scheduledPost.deleteMany).toHaveBeenCalledWith({
        where: { workspaceId: 'personal-ws-1' },
      });
      expect(prisma.workspace.delete).toHaveBeenCalledWith({
        where: { id: 'personal-ws-1' },
      });
    });
  });

  describe('getStatus', () => {
    it('returns request data when code exists', async () => {
      const mockRecord = {
        status: 'COMPLETED',
        requestedAt: new Date(),
        completedAt: new Date(),
      };
      prisma.dataDeletionRequest.findUnique.mockResolvedValue(mockRecord);

      const status = await service.getStatus('valid-code');
      expect(status).toEqual(mockRecord);
    });

    it('throws NotFoundException when code does not exist', async () => {
      prisma.dataDeletionRequest.findUnique.mockResolvedValue(null);
      await expect(service.getStatus('invalid-code')).rejects.toThrow(NotFoundException);
    });
  });
});
