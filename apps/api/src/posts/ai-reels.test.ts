import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PostsService } from './posts.service';
import { parseMp4MoovMetadata } from '../media/video-metadata';

function createServiceSetup(overrides?: {
  media?: Record<string, any>;
  existingReels?: Array<{ publishedAt: Date | null; scheduledFor: Date | null; createdAt: Date }>;
  existingPost?: Record<string, any>;
}) {
  const media = {
    id: 'm1',
    workspaceId: 'w1',
    type: 'VIDEO',
    status: 'VALIDATED',
    width: 1080,
    height: 1920,
    durationMs: 25_000,
    fps: 30,
    processedStorageKey: 'processed/video.mp4',
    rawStorageKey: 'raw/source.mp4',
    storageKey: 'processed/video.mp4',
    ...overrides?.media,
  };

  const existingPost = {
    id: 'p1',
    workspaceId: 'w1',
    facebookPageId: 'page1',
    mediaAssetId: 'm1',
    coverPhotoAssetId: null,
    isAiGenerated: true,
    revision: 1,
    status: 'SCHEDULED',
    facebookObjectId: null,
    facebookCommentId: null,
    facebookPermalink: null,
    firstComment: null,
    scheduledFor: new Date('2026-12-20T15:00:00Z'),
    timezone: 'UTC',
    mediaAsset: media,
    facebookPage: { id: 'page1', name: 'Mi Página' },
    ...overrides?.existingPost,
  };

  const db: any = {
    $transaction: vi.fn().mockImplementation((fn: any) => fn(db)),
    $queryRaw: vi
      .fn()
      .mockResolvedValue([{ id: media.id, workspaceId: 'w1', status: media.status }]),
    facebookPage: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'page1',
        name: 'Mi Página',
        selectionStatus: 'SELECTED',
        accessStatus: 'ACTIVE',
      }),
      findMany: vi.fn().mockImplementation(({ where }: any = {}) => {
        const allPages = [
          { id: 'page1', name: 'Mi Página' },
          { id: 'page2', name: 'Página Dos' },
        ];
        const ids: string[] | undefined = where?.id?.in;
        return Promise.resolve(ids ? allPages.filter((p) => ids.includes(p.id)) : allPages);
      }),
    },
    mediaAsset: {
      findFirst: vi.fn().mockResolvedValue(media),
      update: vi.fn().mockResolvedValue(media),
    },
    scheduledPost: {
      create: vi
        .fn()
        .mockImplementation(({ data }) => Promise.resolve({ ...data, id: 'p_new', revision: 1 })),
      createManyAndReturn: vi.fn().mockImplementation(({ data }) => Promise.resolve(data)),
      findMany: vi.fn().mockResolvedValue(overrides?.existingReels ?? []),
      findFirst: vi.fn().mockResolvedValue(existingPost),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auditEvent: {
      create: vi.fn().mockResolvedValue({}),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    outboxEvent: {
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi.fn().mockResolvedValue({ id: 'out-1' }),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const scheduling = {
    assertRetryAvailable: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
  };

  const storage = {
    presignDownload: vi.fn().mockResolvedValue('https://signed.r2/video.mp4'),
  };

  const outbox = { notifyRelay: vi.fn() };
  const service = new PostsService(
    db as never,
    scheduling as never,
    storage as never,
    outbox as never,
  );
  return { service, db, media, existingPost };
}

describe('PostsService AI Reels validation, quota and persistence (Fase 2, 4, 12)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('persists isAiGenerated=true on create and createBatch, and defaults to false', async () => {
    const { service, db } = createServiceSetup();

    await service.create('u1', 'w1', {
      facebookPageId: 'page1',
      mediaAssetId: 'm1',
      timezone: 'UTC',
      message: 'Reel normal',
    } as any);
    expect(db.scheduledPost.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isAiGenerated: false }),
      }),
    );

    await service.createBatch('u1', 'w1', {
      facebookPageIds: ['page1', 'page2'],
      mediaAssetId: 'm1',
      timezone: 'UTC',
      message: 'Reel con IA',
      publishNow: true,
      isAiGenerated: true,
    } as any);
    expect(db.scheduledPost.createManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({ facebookPageId: 'page1', isAiGenerated: true }),
          expect.objectContaining({ facebookPageId: 'page2', isAiGenerated: true }),
        ],
      }),
    );
  });

  it('rejects images and incompatible videos (aspect ratio, duration, resolution, fps) when isAiGenerated=true', async () => {
    const imgSetup = createServiceSetup({ media: { type: 'IMAGE' } });
    await expect(
      imgSetup.service.createBatch('u1', 'w1', {
        facebookPageIds: ['page1'],
        mediaAssetId: 'm1',
        timezone: 'UTC',
        message: 'Foto con IA',
        publishNow: true,
        isAiGenerated: true,
      } as any),
    ).rejects.toThrow(BadRequestException);

    const landscapeSetup = createServiceSetup({ media: { width: 1920, height: 1080 } });
    await expect(
      landscapeSetup.service.create('u1', 'w1', {
        facebookPageId: 'page1',
        mediaAssetId: 'm1',
        timezone: 'UTC',
        message: 'Horizontal',
        isAiGenerated: true,
      } as any),
    ).rejects.toThrow('9:16');

    const longSetup = createServiceSetup({ media: { durationMs: 95_000 } });
    await expect(
      longSetup.service.create('u1', 'w1', {
        facebookPageId: 'page1',
        mediaAssetId: 'm1',
        timezone: 'UTC',
        message: 'Muy largo',
        isAiGenerated: true,
      } as any),
    ).rejects.toThrow('3 y 90');

    const lowResSetup = createServiceSetup({ media: { width: 360, height: 640 } });
    await expect(
      lowResSetup.service.create('u1', 'w1', {
        facebookPageId: 'page1',
        mediaAssetId: 'm1',
        timezone: 'UTC',
        message: 'Baja resolución',
        isAiGenerated: true,
      } as any),
    ).rejects.toThrow('540×960');

    const lowFpsSetup = createServiceSetup({ media: { fps: 18 } });
    await expect(
      lowFpsSetup.service.create('u1', 'w1', {
        facebookPageId: 'page1',
        mediaAssetId: 'm1',
        timezone: 'UTC',
        message: 'Pocos fps',
        isAiGenerated: true,
      } as any),
    ).rejects.toThrow('24 y 60 fps');
  });

  it('preserves isAiGenerated on partial update when field is omitted', async () => {
    const { service, db, existingPost } = createServiceSetup();
    vi.spyOn(service, 'get').mockResolvedValue(existingPost as never);

    await service.update('u1', 'w1', 'p1', { message: 'Descripción editada' });

    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          message: 'Descripción editada',
          isAiGenerated: true,
        }),
      }),
    );
  });

  it('enforces the 30 AI Reels per page per 24h rolling quota and exposes remaining count', async () => {
    const now = new Date();
    const recent30 = Array.from({ length: 30 }, (_, idx) => ({
      publishedAt: new Date(now.getTime() - idx * 60_000),
      scheduledFor: null,
      createdAt: now,
    }));

    const { service } = createServiceSetup({ existingReels: recent30 });

    await expect(
      service.createBatch('u1', 'w1', {
        facebookPageIds: ['page1'],
        mediaAssetId: 'm1',
        timezone: 'UTC',
        message: 'Excede cuota',
        publishNow: true,
        isAiGenerated: true,
      } as any),
    ).rejects.toThrow('30 Reels en 24 horas');

    const quota = await service.getReelsQuota('w1', {});
    expect(quota.limit).toBe(30);
    expect(quota.pages[0]).toMatchObject({ id: 'page1', used: 30, remaining: 0 });
  });

  it('rejects AI Reels creation clearly when feature flag META_AI_REELS_ENABLED=false', async () => {
    vi.stubEnv('META_AI_REELS_ENABLED', 'false');
    const { service } = createServiceSetup();

    await expect(
      service.createBatch('u1', 'w1', {
        facebookPageIds: ['page1'],
        mediaAssetId: 'm1',
        timezone: 'UTC',
        message: 'Desactivado',
        publishNow: true,
        isAiGenerated: true,
      } as any),
    ).rejects.toThrow('desactivada');
  });

  it('parses width, height (with 90deg rotation), durationMs and fps from MP4 moov buffer', () => {
    const makeBox = (type: string, payload: Buffer) => {
      const header = Buffer.alloc(8);
      header.writeUInt32BE(8 + payload.length, 0);
      header.write(type, 4, 'ascii');
      return Buffer.concat([header, payload]);
    };

    const mvhd = Buffer.alloc(20);
    mvhd.writeUInt32BE(1000, 12);
    mvhd.writeUInt32BE(15000, 16); // 15s

    const tkhd = Buffer.alloc(84);
    // 90 deg rotation matrix: a=0, b=1 (65536)
    tkhd.writeInt32BE(0, 40);
    tkhd.writeInt32BE(65536, 44);
    tkhd.writeUInt32BE(1920 << 16, 76); // raw width 1920
    tkhd.writeUInt32BE(1080 << 16, 80); // raw height 1080 -> rotated 1080x1920

    const hdlr = Buffer.alloc(12);
    hdlr.write('vide', 8, 'ascii');
    const mdhd = Buffer.alloc(20);
    mdhd.writeUInt32BE(30000, 12);
    mdhd.writeUInt32BE(450000, 16);
    const stts = Buffer.alloc(16);
    stts.writeUInt32BE(1, 4);
    stts.writeUInt32BE(450, 8);
    stts.writeUInt32BE(1000, 12); // 30 fps

    const stbl = makeBox('stbl', makeBox('stts', stts));
    const minf = makeBox('minf', stbl);
    const mdia = makeBox(
      'mdia',
      Buffer.concat([makeBox('hdlr', hdlr), makeBox('mdhd', mdhd), minf]),
    );
    const trak = makeBox('trak', Buffer.concat([makeBox('tkhd', tkhd), mdia]));
    const moov = makeBox('moov', Buffer.concat([makeBox('mvhd', mvhd), trak]));

    expect(parseMp4MoovMetadata(moov)).toEqual({
      width: 1080,
      height: 1920,
      durationMs: 15000,
      fps: 30,
    });
  });
});
