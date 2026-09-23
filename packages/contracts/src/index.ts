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
export const createPostBatchSchema = createPostSchema
  .omit({ facebookPageId: true })
  .extend({
    facebookPageIds: z
      .array(z.string().min(1))
      .min(1, 'Selecciona al menos una Page')
      .max(100, 'No puedes seleccionar más de 100 Pages')
      .refine((ids) => new Set(ids).size === ids.length, 'Duplicate Page IDs'),
    publishNow: z.boolean().default(false),
  })
  .superRefine((value, context) => {
    if (!value.publishNow && !value.scheduledFor) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scheduledFor'],
        message: 'La fecha programada es obligatoria',
      });
    }
  });
export const updatePostSchema = createPostSchema.partial();
export const postListQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(50),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  pageId: z.string().optional(),
  status: z.enum(postStatuses).optional(),
});
export type CreatePostInput = z.infer<typeof createPostSchema>;
export type CreatePostBatchInput = z.infer<typeof createPostBatchSchema>;
export type PresignMediaInput = z.infer<typeof presignMediaSchema>;

export const metaAuthIntents = ['SIGNUP_OR_LOGIN', 'REAUTHORIZE'] as const;
export const pageSelectionStatuses = ['AVAILABLE', 'SELECTED', 'DISABLED'] as const;
export const pageAccessStatuses = ['ACTIVE', 'ACCESS_LOST', 'TOKEN_ERROR'] as const;
export const startMetaAuthSchema = z.object({
  intent: z.enum(metaAuthIntents).default('SIGNUP_OR_LOGIN'),
});
export const selectPagesSchema = z.object({
  pageIds: z
    .array(z.string().min(1))
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, 'Duplicate Page IDs'),
});
export const pageSelectionSchema = z.object({ selected: z.boolean() });

export type MetaAuthIntent = (typeof metaAuthIntents)[number];
export type SafeFacebookPageDto = {
  id: string;
  facebookPageId: string;
  name: string;
  pictureUrl: string | null;
  selectionStatus: (typeof pageSelectionStatuses)[number];
  accessStatus: (typeof pageAccessStatuses)[number];
  canPublish: boolean;
  canComment: boolean;
  selectedAt: string | null;
  lastSeenAt: string | null;
  lastSyncedAt: string | null;
};

const publishTasks = new Set(['CREATE_CONTENT', 'MANAGE', 'ADMINISTER']);
const commentTasks = new Set(['MODERATE', 'MANAGE', 'ADMINISTER']);
export const canPublishToPage = (tasks: readonly string[]) =>
  tasks.some((task) => publishTasks.has(task));
export const canCommentAsPage = (tasks: readonly string[]) =>
  tasks.some((task) => commentTasks.has(task));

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
