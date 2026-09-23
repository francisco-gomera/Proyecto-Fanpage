import type { PostStatus } from '@fanpage/database';
const transitions: Record<PostStatus, readonly PostStatus[]> = {
  DRAFT: ['SCHEDULED', 'QUEUED', 'CANCELLED'],
  SCHEDULED: ['QUEUED', 'DRAFT', 'CANCELLED'],
  QUEUED: ['PUBLISHING', 'CANCELLED'],
  PUBLISHING: ['PROCESSING_MEDIA', 'PUBLISHED', 'PUBLISH_FAILED', 'PUBLISH_UNKNOWN'],
  PUBLISH_UNKNOWN: ['PROCESSING_MEDIA', 'PUBLISHED', 'PUBLISH_FAILED'],
  PROCESSING_MEDIA: ['PUBLISHED', 'PUBLISH_FAILED'],
  PUBLISHED: ['COMMENT_PENDING', 'COMPLETED'],
  COMMENT_PENDING: ['COMPLETED', 'COMMENT_FAILED'],
  COMPLETED: [],
  PUBLISH_FAILED: ['QUEUED', 'CANCELLED'],
  COMMENT_FAILED: ['COMMENT_PENDING', 'CANCELLED'],
  CANCELLED: [],
};
export const canTransition = (from: PostStatus, to: PostStatus) =>
  transitions[from]?.includes(to) ?? false;
