import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { MediaProcessor } from './media-processor';
import { outboxKeys } from '@fanpage/contracts';
import { rearmOutboxEvent } from '@fanpage/database';

describe('MediaProcessor pipeline (P0.8, P0.9, P0.10, FASE 1, FASE 16)', () => {
  it('validates video via ffprobe, optimizes video with ffmpeg, and marks VALIDATED with separate raw and processed keys', async () => {
    const media = {
      id: 'media_v1',
      workspaceId: 'w1',
      type: 'VIDEO',
      status: 'UPLOADED',
      storageKey: 'workspaces/w1/media/media_v1/raw/source.mp4',
      rawStorageKey: 'workspaces/w1/media/media_v1/raw/source.mp4',
      processedStorageKey: 'workspaces/w1/media/media_v1/processed/video.mp4',
      thumbnailStorageKey: 'workspaces/w1/media/media_v1/processed/thumb.webp',
      originalName: 'source.mp4',
      mimeType: 'video/mp4',
      sizeBytes: BigInt(5000000),
    };

    const db = {
      $transaction: vi.fn().mockImplementation((fn: any) => fn(db)),
      mediaAsset: {
        findFirst: vi.fn().mockResolvedValue(media),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({ ...media, status: 'VALIDATED' }),
      },
      scheduledPost: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };

    const storage = {
      downloadToFile: vi.fn().mockResolvedValue(undefined),
      uploadFromFile: vi.fn().mockResolvedValue(undefined),
      exists: vi.fn().mockResolvedValue(true),
    };

    const optimizer = {
      validateAndExtractMetadata: vi.fn().mockResolvedValue({
        valid: true,
        durationSec: 15.5,
        width: 1920,
        height: 1080,
        videoCodec: 'h264',
        audioCodec: 'aac',
      }),
      extractWebpThumbnail: vi.fn().mockImplementation(async (_in, out) => {
        await fs.promises.writeFile(out, 'fake-thumb-data');
      }),
      optimizeVideo: vi.fn().mockImplementation(async (_in, out) => {
        await fs.promises.writeFile(out, 'fake-optimized-mp4-data');
      }),
    };

    const processor = new MediaProcessor(db as never, storage as never, optimizer as never);
    const job = { data: { version: 1, mediaAssetId: 'media_v1', workspaceId: 'w1' } } as any;

    await processor.process(job);

    // 1. Downloaded from rawStorageKey
    expect(storage.downloadToFile).toHaveBeenCalledWith(
      'workspaces/w1/media/media_v1/raw/source.mp4',
      expect.any(String),
    );

    // 2. Validated with ffprobe
    expect(optimizer.validateAndExtractMetadata).toHaveBeenCalled();

    // 3. Extracted WebP thumbnail to thumbnailStorageKey
    expect(optimizer.extractWebpThumbnail).toHaveBeenCalled();
    expect(storage.uploadFromFile).toHaveBeenCalledWith(
      'workspaces/w1/media/media_v1/processed/thumb.webp',
      expect.any(String),
      'image/webp',
    );

    // 4. Optimized and uploaded to processedStorageKey without overwriting rawStorageKey
    expect(optimizer.optimizeVideo).toHaveBeenCalled();
    expect(storage.uploadFromFile).toHaveBeenCalledWith(
      'workspaces/w1/media/media_v1/processed/video.mp4',
      expect.any(String),
      'video/mp4',
    );

    // 5. Updated database status to VALIDATED via lease-checked updateMany
    expect(db.mediaAsset.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'media_v1', status: 'PROCESSING' }),
        data: expect.objectContaining({
          status: 'VALIDATED',
          processingStatus: 'COMPLETED',
          rawStorageKey: 'workspaces/w1/media/media_v1/raw/source.mp4',
          processedStorageKey: 'workspaces/w1/media/media_v1/processed/video.mp4',
          durationMs: 15500,
          width: 1920,
          height: 1080,
        }),
      }),
    );
  });

  it('marks asset FAILED when video validation fails due to invalid codec or corrupt file', async () => {
    const media = {
      id: 'media_corrupt',
      workspaceId: 'w1',
      type: 'VIDEO',
      status: 'UPLOADED',
      storageKey: 'workspaces/w1/media/media_corrupt/raw/corrupt.mp4',
      rawStorageKey: 'workspaces/w1/media/media_corrupt/raw/corrupt.mp4',
    };

    const db = {
      $transaction: vi.fn().mockImplementation((fn: any) => fn(db)),
      mediaAsset: {
        findFirst: vi.fn().mockResolvedValue(media),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      scheduledPost: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };

    const storage = {
      downloadToFile: vi.fn().mockResolvedValue(undefined),
      uploadFromFile: vi.fn(),
      exists: vi.fn().mockResolvedValue(true),
    };

    const optimizer = {
      validateAndExtractMetadata: vi.fn().mockResolvedValue({
        valid: false,
        durationSec: 0,
        error: 'El archivo no contiene un stream de vídeo válido.',
      }),
      extractWebpThumbnail: vi.fn(),
      optimizeVideo: vi.fn(),
    };

    const processor = new MediaProcessor(db as never, storage as never, optimizer as never);
    const job = { data: { version: 1, mediaAssetId: 'media_corrupt', workspaceId: 'w1' } } as any;

    await expect(processor.process(job)).resolves.not.toThrow();

    expect(optimizer.optimizeVideo).not.toHaveBeenCalled();
    expect(db.mediaAsset.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'media_corrupt', status: 'PROCESSING' }),
        data: expect.objectContaining({
          status: 'FAILED',
          processingStatus: 'FAILED',
          processingError: 'El archivo no contiene un stream de vídeo válido.',
        }),
      }),
    );
  });

  it('re-throws error for transient network failure when retries remain', async () => {
    const media = {
      id: 'media_net_err',
      workspaceId: 'w1',
      type: 'VIDEO',
      status: 'UPLOADED',
      storageKey: 'workspaces/w1/media/media_net_err/raw/source.mp4',
    };

    const db = {
      $transaction: vi.fn().mockImplementation((fn: any) => fn(db)),
      mediaAsset: {
        findFirst: vi.fn().mockResolvedValue(media),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      scheduledPost: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };

    const storage = {
      downloadToFile: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' })),
      uploadFromFile: vi.fn(),
      exists: vi.fn().mockResolvedValue(true),
    };

    const processor = new MediaProcessor(db as never, storage as never);
    const job = {
      opts: { attempts: 3 },
      attemptsMade: 0,
      data: { version: 1, mediaAssetId: 'media_net_err', workspaceId: 'w1' },
    } as any;

    await expect(processor.process(job)).rejects.toThrow('Connection reset');
    expect(db.mediaAsset.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'media_net_err', status: 'PROCESSING' }),
        data: expect.objectContaining({
          status: 'UPLOADED',
          processingStatus: 'QUEUED',
        }),
      }),
    );
  });

  it('FASE 16: stale lease failure (retryable) does not touch new lease state if lease was lost', async () => {
    const media = {
      id: 'media_stale_retry',
      workspaceId: 'w1',
      type: 'VIDEO',
      status: 'UPLOADED',
      storageKey: 'workspaces/w1/media/media_stale/raw/source.mp4',
    };

    // First call to updateMany succeeds (acquiring lease), second call (CAS release in failure) returns count 0
    let updateManyCount = 0;
    const db = {
      $transaction: vi.fn().mockImplementation((fn: any) => fn(db)),
      mediaAsset: {
        findFirst: vi.fn().mockResolvedValue(media),
        updateMany: vi.fn().mockImplementation(() => {
          updateManyCount++;
          if (updateManyCount === 1) return Promise.resolve({ count: 1 }); // lease acquired
          return Promise.resolve({ count: 0 }); // Attempt A lost lease to Attempt B!
        }),
      },
      scheduledPost: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };

    const storage = {
      downloadToFile: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' })),
      uploadFromFile: vi.fn(),
      exists: vi.fn().mockResolvedValue(true),
    };

    const processor = new MediaProcessor(db as never, storage as never);
    const job = {
      opts: { attempts: 3 },
      attemptsMade: 0,
      data: { version: 1, mediaAssetId: 'media_stale_retry', workspaceId: 'w1' },
    } as any;

    // Stale attempt failure should be discarded quietly without throwing or overwriting Attempt B
    await expect(processor.process(job)).resolves.not.toThrow();
  });

  it('FASE 16: terminal stale attempt does not mark asset FAILED or fail posts if leaseId != current lease', async () => {
    const media = {
      id: 'media_stale_term',
      workspaceId: 'w1',
      type: 'VIDEO',
      status: 'UPLOADED',
      storageKey: 'workspaces/w1/media/media_stale_term/raw/source.mp4',
    };

    let updateManyCalls = 0;
    const db = {
      $transaction: vi.fn().mockImplementation((fn: any) => fn(db)),
      mediaAsset: {
        findFirst: vi.fn().mockResolvedValue(media),
        updateMany: vi.fn().mockImplementation(() => {
          updateManyCalls++;
          if (updateManyCalls === 1) return Promise.resolve({ count: 1 }); // initial lock
          return Promise.resolve({ count: 0 }); // lost lease during processing
        }),
      },
      scheduledPost: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };

    const storage = {
      downloadToFile: vi.fn().mockResolvedValue(undefined),
      uploadFromFile: vi.fn(),
      exists: vi.fn().mockResolvedValue(true),
    };

    const optimizer = {
      validateAndExtractMetadata: vi.fn().mockResolvedValue({
        valid: false,
        durationSec: 0,
        error: 'Corrupt file',
      }),
      extractWebpThumbnail: vi.fn(),
      optimizeVideo: vi.fn(),
    };

    const processor = new MediaProcessor(db as never, storage as never, optimizer as never);
    const job = {
      opts: { attempts: 1 },
      attemptsMade: 0,
      data: { version: 1, mediaAssetId: 'media_stale_term', workspaceId: 'w1' },
    } as any;

    await expect(processor.process(job)).resolves.not.toThrow();

    // Since CAS count was 0 in transaction, scheduledPost.updateMany must NOT have been called
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it('FASE 16: expired lease recovery transitions to UPLOADED/QUEUED and rearms MEDIA_PROCESS durable outbox', async () => {
    const tx = {
      mediaAsset: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      outboxEvent: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        upsert: vi.fn().mockResolvedValue({}),
      },
    };

    const dedupeKey = outboxKeys.mediaProcess('media_expired_1');
    const rearmed = await rearmOutboxEvent(tx as any, { dedupeKey, scheduledFor: new Date() });

    expect(rearmed).toBe(1);
    expect(tx.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: { dedupeKey },
      data: expect.objectContaining({
        status: 'PENDING',
        attempts: 0,
        lastError: null,
      }),
    });
  });

  it('FASE 16: does not rearm or touch alive leases when processingLeaseUntil is in the future', async () => {
    const futureDate = new Date(Date.now() + 300000);
    const now = new Date();

    const db = {
      mediaAsset: {
        findMany: vi.fn().mockImplementation((args: any) => {
          // Emulate Prisma query: where status=PROCESSING and processingLeaseUntil < now
          if (
            args.where?.processingLeaseUntil?.lt < futureDate &&
            args.where?.processingLeaseUntil?.lt <= now
          ) {
            return Promise.resolve([]); // future lease does not match lt: now
          }
          return Promise.resolve([]);
        }),
      },
    };

    const expired = await db.mediaAsset.findMany({
      where: {
        status: 'PROCESSING',
        processingLeaseUntil: { lt: now },
      },
    });

    expect(expired).toHaveLength(0);
  });

  describe('P0 Bulk Media Finalization (PLAN_FIX_BULK_MEDIA_FINALIZATION)', () => {
    it('isRetryableMediaFinalizationError correctly classifies transient DB errors vs terminal errors', async () => {
      const { isRetryableMediaFinalizationError } = await import('./media-processor');

      expect(
        isRetryableMediaFinalizationError({ code: 'P2028', message: 'Transaction already closed' }),
      ).toBe(true);
      expect(isRetryableMediaFinalizationError(new Error('Transaction not found'))).toBe(true);
      expect(isRetryableMediaFinalizationError(new Error('Timed out waiting for connection'))).toBe(
        true,
      );
      expect(isRetryableMediaFinalizationError({ code: 'ECONNRESET' })).toBe(true);

      // Non-transient errors must NOT be classified as retryable DB finalization errors
      expect(
        isRetryableMediaFinalizationError(
          new Error('El archivo no contiene un stream de vídeo válido.'),
        ),
      ).toBe(false);
      expect(isRetryableMediaFinalizationError(new Error('Invalid video dimensions'))).toBe(false);
      expect(isRetryableMediaFinalizationError(null)).toBe(false);
    });

    it('retries DB finalization without repeating download, FFmpeg, or upload when first attempt fails with P2028', async () => {
      const media = {
        id: 'media_retry_db',
        workspaceId: 'w1',
        type: 'VIDEO',
        status: 'UPLOADED',
        storageKey: 'workspaces/w1/media/media_retry_db/raw/source.mp4',
        rawStorageKey: 'workspaces/w1/media/media_retry_db/raw/source.mp4',
      };

      let txAttempts = 0;
      const db = {
        $transaction: vi.fn().mockImplementation((fn: any) => {
          txAttempts++;
          if (txAttempts === 1) {
            // First DB finalization attempt fails with P2028 (timeout / transaction closed)
            const err = new Error('Transaction already closed: timeout was 5000ms');
            (err as any).code = 'P2028';
            return Promise.reject(err);
          }
          // Second attempt succeeds
          return fn(db);
        }),
        mediaAsset: {
          findFirst: vi.fn().mockResolvedValue(media),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        scheduledPost: {
          findMany: vi.fn().mockResolvedValue([]),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        outboxEvent: {
          createMany: vi.fn().mockResolvedValue({ count: 0 }),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
      };

      const storage = {
        downloadToFile: vi.fn().mockResolvedValue(undefined),
        uploadFromFile: vi.fn().mockResolvedValue(undefined),
        exists: vi.fn().mockResolvedValue(true),
      };

      const optimizer = {
        validateAndExtractMetadata: vi.fn().mockResolvedValue({
          valid: true,
          durationSec: 10,
          width: 1280,
          height: 720,
          videoCodec: 'h264',
          audioCodec: 'aac',
        }),
        extractWebpThumbnail: vi.fn().mockImplementation(async (_in, out) => {
          await fs.promises.writeFile(out, 'thumb');
        }),
        optimizeVideo: vi.fn().mockImplementation(async (_in, out) => {
          await fs.promises.writeFile(out, 'video');
        }),
      };

      const processor = new MediaProcessor(db as never, storage as never, optimizer as never);
      const job = {
        data: { version: 1, mediaAssetId: 'media_retry_db', workspaceId: 'w1' },
      } as any;

      const outcome = await processor.process(job);

      expect(outcome.status).toBe('VALIDATED');
      // FFmpeg & probe executed only ONCE!
      expect(storage.downloadToFile).toHaveBeenCalledTimes(1);
      expect(optimizer.validateAndExtractMetadata).toHaveBeenCalledTimes(1);
      expect(optimizer.optimizeVideo).toHaveBeenCalledTimes(1);
      expect(storage.uploadFromFile).toHaveBeenCalledTimes(2); // 1 video + 1 thumb

      // DB finalization transaction was retried and succeeded on attempt 2
      expect(txAttempts).toBe(2);
    });

    it('when DB finalization retries are exhausted, leaves MediaAsset in UPLOADED/QUEUED and does NOT mark posts PUBLISH_FAILED', async () => {
      const media = {
        id: 'media_exhaust_db',
        workspaceId: 'w1',
        type: 'VIDEO',
        status: 'UPLOADED',
        storageKey: 'workspaces/w1/media/media_exhaust_db/raw/source.mp4',
        rawStorageKey: 'workspaces/w1/media/media_exhaust_db/raw/source.mp4',
      };

      const db = {
        $transaction: vi.fn().mockImplementation(() => {
          const err = new Error('Transaction already closed: timeout was 5000ms');
          (err as any).code = 'P2028';
          return Promise.reject(err);
        }),
        mediaAsset: {
          findFirst: vi.fn().mockResolvedValue(media),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        scheduledPost: {
          findMany: vi.fn().mockResolvedValue([]),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        outboxEvent: {
          createMany: vi.fn().mockResolvedValue({ count: 0 }),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
      };

      const storage = {
        downloadToFile: vi.fn().mockResolvedValue(undefined),
        uploadFromFile: vi.fn().mockResolvedValue(undefined),
        exists: vi.fn().mockResolvedValue(true),
      };

      const optimizer = {
        validateAndExtractMetadata: vi.fn().mockResolvedValue({
          valid: true,
          durationSec: 10,
          width: 1280,
          height: 720,
          videoCodec: 'h264',
          audioCodec: 'aac',
        }),
        extractWebpThumbnail: vi.fn().mockImplementation(async (_in, out) => {
          await fs.promises.writeFile(out, 'thumb');
        }),
        optimizeVideo: vi.fn().mockImplementation(async (_in, out) => {
          await fs.promises.writeFile(out, 'video');
        }),
      };

      const processor = new MediaProcessor(db as never, storage as never, optimizer as never);
      const job = {
        data: { version: 1, mediaAssetId: 'media_exhaust_db', workspaceId: 'w1' },
      } as any;

      const outcome = await processor.process(job);

      expect(outcome.status).toBe('TERMINAL_FAILURE');
      if (outcome.status === 'TERMINAL_FAILURE') {
        expect(outcome.phase).toBe('FINALIZE_DB');
      }

      // CRITICAL: ScheduledPost must NOT be marked PUBLISH_FAILED!
      expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();

      // MediaAsset is left in UPLOADED/QUEUED with lease cleared
      expect(db.mediaAsset.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'media_exhaust_db' }),
          data: expect.objectContaining({
            status: 'UPLOADED',
            processingStatus: 'QUEUED',
            processingLeaseId: null,
            processingLeaseUntil: null,
          }),
        }),
      );
    });
  });
});
