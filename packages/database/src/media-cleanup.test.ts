import { describe, expect, it, vi } from 'vitest';
import { cleanupTerminalMediaAssets, cleanupCancelledMediaAssets } from './media-cleanup';

describe('media-cleanup policy and storage helper (FASE 6, FASE 20)', () => {
  it('does not delete any storage if any page is still pending (e.g. WAITING_MEDIA)', async () => {
    const storage = {
      delete: vi.fn().mockResolvedValue(undefined),
    };

    const media = {
      id: 'm1',
      type: 'VIDEO',
      storageKey: 'workspaces/w1/media/m1/raw/video.mp4',
      rawStorageKey: 'workspaces/w1/media/m1/raw/video.mp4',
      processedStorageKey: 'workspaces/w1/media/m1/processed/video.mp4',
      thumbnailStorageKey: 'workspaces/w1/media/m1/processed/thumb.webp',
      posts: [
        { id: 'p1', status: 'COMPLETED' },
        { id: 'p2', status: 'WAITING_MEDIA' }, // pending!
      ],
    };

    const cleaned = await cleanupTerminalMediaAssets(storage, media);
    expect(cleaned).toBe(false);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('does not delete storage if any page is in error state (e.g. PUBLISH_FAILED)', async () => {
    const storage = {
      delete: vi.fn().mockResolvedValue(undefined),
    };

    const media = {
      id: 'm1',
      type: 'VIDEO',
      storageKey: 'workspaces/w1/media/m1/raw/video.mp4',
      rawStorageKey: 'workspaces/w1/media/m1/raw/video.mp4',
      processedStorageKey: 'workspaces/w1/media/m1/processed/video.mp4',
      thumbnailStorageKey: 'workspaces/w1/media/m1/processed/thumb.webp',
      posts: [
        { id: 'p1', status: 'COMPLETED' },
        { id: 'p2', status: 'PUBLISH_FAILED' }, // failed!
      ],
    };

    const cleaned = await cleanupTerminalMediaAssets(storage, media);
    expect(cleaned).toBe(false);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('deletes raw and processed video on full completion, but preserves thumbnailStorageKey for UI history', async () => {
    const storage = {
      delete: vi.fn().mockResolvedValue(undefined),
    };

    const media = {
      id: 'm1',
      type: 'VIDEO',
      storageKey: 'workspaces/w1/media/m1/processed/video.mp4',
      rawStorageKey: 'workspaces/w1/media/m1/raw/video.mp4',
      processedStorageKey: 'workspaces/w1/media/m1/processed/video.mp4',
      thumbnailStorageKey: 'workspaces/w1/media/m1/processed/thumb.webp',
      posts: [
        { id: 'p1', status: 'COMPLETED' },
        { id: 'p2', status: 'PUBLISHED' },
      ],
    };

    const cleaned = await cleanupTerminalMediaAssets(storage, media);
    expect(cleaned).toBe(true);

    // Raw and processed deleted
    expect(storage.delete).toHaveBeenCalledWith('workspaces/w1/media/m1/raw/video.mp4');
    expect(storage.delete).toHaveBeenCalledWith('workspaces/w1/media/m1/processed/video.mp4');

    // Thumbnail MUST NOT be deleted
    expect(storage.delete).not.toHaveBeenCalledWith('workspaces/w1/media/m1/processed/thumb.webp');
  });

  it('FASE 20: partial cancellation of 1 page when others are WAITING_MEDIA does not delete media or thumbnail', async () => {
    const storage = {
      delete: vi.fn().mockResolvedValue(undefined),
    };

    const media = {
      id: 'm1',
      type: 'VIDEO',
      storageKey: 'workspaces/w1/media/m1/raw/video.mp4',
      rawStorageKey: 'workspaces/w1/media/m1/raw/video.mp4',
      processedStorageKey: 'workspaces/w1/media/m1/processed/video.mp4',
      thumbnailStorageKey: 'workspaces/w1/media/m1/processed/thumb.webp',
      posts: [
        { id: 'p1', status: 'CANCELLED' }, // Page A cancelled
        { id: 'p2', status: 'WAITING_MEDIA' }, // Page B
        { id: 'p3', status: 'WAITING_MEDIA' }, // Page C
      ],
    };

    const result = await cleanupCancelledMediaAssets(storage, media, 'p1');
    expect(result.allCancelled).toBe(false);
    expect(result.cleanedUp).toBe(false);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('purges everything including thumbnail using thumbnailStorageKey when all pages are cancelled', async () => {
    const storage = {
      delete: vi.fn().mockResolvedValue(undefined),
    };

    const media = {
      id: 'm1',
      type: 'VIDEO',
      storageKey: 'workspaces/w1/media/m1/raw/video.mp4',
      rawStorageKey: 'workspaces/w1/media/m1/raw/video.mp4',
      processedStorageKey: 'workspaces/w1/media/m1/processed/video.mp4',
      thumbnailStorageKey: 'workspaces/w1/media/m1/processed/thumb.webp',
      posts: [{ id: 'p1', status: 'CANCELLED' }],
    };

    const result = await cleanupCancelledMediaAssets(storage, media, 'p1');
    expect(result.allCancelled).toBe(true);
    expect(result.cleanedUp).toBe(true);

    expect(storage.delete).toHaveBeenCalledWith('workspaces/w1/media/m1/raw/video.mp4');
    expect(storage.delete).toHaveBeenCalledWith('workspaces/w1/media/m1/processed/video.mp4');
    expect(storage.delete).toHaveBeenCalledWith('workspaces/w1/media/m1/processed/thumb.webp');
  });
});
