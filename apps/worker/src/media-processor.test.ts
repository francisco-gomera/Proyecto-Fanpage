import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { MediaProcessor } from './media-processor';

describe('MediaProcessor pipeline (P0.8, P0.9, P0.10)', () => {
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
        update: vi.fn().mockResolvedValue({ ...media, status: 'FAILED' }),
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
    expect(db.mediaAsset.update).toHaveBeenCalledWith({
      where: { id: 'media_corrupt' },
      data: expect.objectContaining({
        status: 'FAILED',
        processingStatus: 'FAILED',
        processingError: 'El archivo no contiene un stream de vídeo válido.',
      }),
    });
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
        update: vi.fn().mockResolvedValue(media),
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
    expect(db.mediaAsset.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'UPLOADED',
          processingStatus: 'QUEUED',
        }),
      }),
    );
  });
});
