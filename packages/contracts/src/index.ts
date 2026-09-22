import { z } from 'zod';

export const mediaTypes = ['IMAGE', 'VIDEO'] as const;
export const postStatuses = [
  'DRAFT',
  'SCHEDULED',
  'QUEUED',
  'PUBLISHING',
  'PROCESSING_MEDIA',
  'PUBLISHED',
  'COMMENT_PENDING',
  'COMPLETED',
  'PUBLISH_FAILED',
  'COMMENT_FAILED',
  'CANCELLED',
] as const;
export const presignMediaSchema = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime']),
  sizeBytes: z.number().int().positive(),
});
export const createPostSchema = z.object({
  facebookPageId: z.string().min(1),
  mediaAssetId: z.string().min(1),
  message: z.string().max(63206).default(''),
  firstComment: z
    .string()
    .max(8000)
    .nullable()
    .optional()
    .transform((v) => v?.trim() || null),
  scheduledFor: z.string().datetime().nullable().optional(),
  timezone: z.string().refine((value) => {
    try {
      Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Invalid IANA timezone'),
});
export const updatePostSchema = createPostSchema.partial();
export const postListQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  pageId: z.string().optional(),
  status: z.enum(postStatuses).optional(),
});
export type CreatePostInput = z.infer<typeof createPostSchema>;
export type PresignMediaInput = z.infer<typeof presignMediaSchema>;

export type PublishMediaJobV1 = { version: 1; postId: string; revision: number };
export type MetaApiError = {
  category: 'AUTH' | 'PERMISSION' | 'RATE_LIMIT' | 'VALIDATION' | 'TRANSIENT' | 'UNKNOWN';
  code?: string;
  subcode?: string;
  isTransient: boolean;
  userMessage: string;
  providerRequestId?: string;
};
export const jobIds = {
  publish: (postId: string, revision: number) => `publish:${postId}:${revision}`,
  process: (postId: string, revision: number) => `process:${postId}:${revision}`,
  comment: (postId: string, revision: number) => `comment:${postId}:${revision}`,
};
