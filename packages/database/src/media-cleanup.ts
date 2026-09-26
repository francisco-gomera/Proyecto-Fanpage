/**
 * Shared media cleanup policy and storage helper for multi-Page publication.
 * Used by both API (posts.service) and Worker (processors).
 */

export interface StorageClientLike {
  delete(key: string): Promise<unknown>;
  exists?(key: string): Promise<boolean>;
}

export type MediaCleanupRecord = {
  id: string;
  type: string;
  storageKey: string;
  rawStorageKey?: string | null;
  processedStorageKey?: string | null;
  thumbnailStorageKey?: string | null;
  posts: Array<{ id: string; status: string; failureResolution?: string | null }>;
};

export const PENDING_MEDIA_POST_STATUSES = [
  'DRAFT',
  'SCHEDULED',
  'WAITING_MEDIA',
  'QUEUED',
  'PUBLISHING',
  'PUBLISH_UNKNOWN',
  'PROCESSING_MEDIA',
] as const;

export const FAILED_MEDIA_POST_STATUSES = ['PUBLISH_FAILED', 'COMMENT_FAILED'] as const;

export function hasPendingPostsForMedia(
  posts: Array<{ id: string; status: string }>,
  excludePostId?: string,
): boolean {
  return posts.some(
    (p) =>
      p.id !== excludePostId &&
      (PENDING_MEDIA_POST_STATUSES as readonly string[]).includes(p.status),
  );
}

export function hasFailedPostsForMedia(
  posts: Array<{ id: string; status: string; failureResolution?: string | null }>,
  excludePostId?: string,
): boolean {
  return posts.some(
    (p) =>
      p.id !== excludePostId &&
      (FAILED_MEDIA_POST_STATUSES as readonly string[]).includes(p.status) &&
      (p.failureResolution ?? 'NONE') === 'NONE',
  );
}

export function hasActiveOrCompletedPostsForMedia(
  posts: Array<{ id: string; status: string; failureResolution?: string | null }>,
  excludePostId?: string,
): boolean {
  return posts.some((p) => p.id !== excludePostId && p.status !== 'CANCELLED');
}

/**
 * When all posts for a video reach terminal states (e.g., COMPLETED/PUBLISHED):
 * - If ANY post is still pending (WAITING_MEDIA, PUBLISHING, etc.): preserve all storage.
 * - If ANY post is failed (PUBLISH_FAILED, COMMENT_FAILED): preserve storage for manual retries/investigation.
 * - When all pages succeed: delete raw and processed video to free R2 storage, but PRESERVE thumbnail for historical UI.
 */
export async function cleanupTerminalMediaAssets(
  storage: StorageClientLike,
  media: MediaCleanupRecord,
): Promise<boolean> {
  if (media.type !== 'VIDEO' || media.posts.length === 0) {
    return false;
  }

  if (hasPendingPostsForMedia(media.posts) || hasFailedPostsForMedia(media.posts)) {
    return false;
  }

  const keysToDelete = new Set<string>();
  if (media.rawStorageKey) {
    keysToDelete.add(media.rawStorageKey);
  }
  if (media.processedStorageKey) {
    keysToDelete.add(media.processedStorageKey);
  }
  if (media.storageKey) {
    keysToDelete.add(media.storageKey);
  }

  // Never delete thumbnailStorageKey here: preserve WebP thumbnail for UI history
  if (media.thumbnailStorageKey) {
    keysToDelete.delete(media.thumbnailStorageKey);
  }

  await Promise.all(Array.from(keysToDelete).map((key) => storage.delete(key).catch(() => {})));

  return true;
}

/**
 * When a post is cancelled:
 * - If all posts referencing this mediaAsset are CANCELLED: delete raw, processed, and thumbnail (using media.thumbnailStorageKey),
 *   allowing caller to mark MediaAsset as DELETED.
 * - If other posts remain active/published: run terminal cleanup check.
 */
export async function cleanupCancelledMediaAssets(
  storage: StorageClientLike,
  media: MediaCleanupRecord,
  cancelledPostId?: string,
): Promise<{ allCancelled: boolean; cleanedUp: boolean }> {
  const hasRemainingPosts = hasActiveOrCompletedPostsForMedia(media.posts, cancelledPostId);

  if (!hasRemainingPosts) {
    // All posts cancelled: purge everything including thumbnail
    const keysToDelete = new Set<string>();
    if (media.storageKey) keysToDelete.add(media.storageKey);
    if (media.rawStorageKey) keysToDelete.add(media.rawStorageKey);
    if (media.processedStorageKey) keysToDelete.add(media.processedStorageKey);
    // Explicitly use thumbnailStorageKey without guessing file path
    if (media.thumbnailStorageKey) keysToDelete.add(media.thumbnailStorageKey);

    await Promise.all(Array.from(keysToDelete).map((key) => storage.delete(key).catch(() => {})));

    return { allCancelled: true, cleanedUp: true };
  }

  const cleanedUp = await cleanupTerminalMediaAssets(storage, media);
  return { allCancelled: false, cleanedUp };
}
