import { z } from 'zod';

export const mediaTypes = ['IMAGE', 'VIDEO'] as const;
export const mediaStatuses = [
  'PENDING_UPLOAD',
  'UPLOADED',
  'PROCESSING',
  'VALIDATED',
  'FAILED',
  'DELETED',
] as const;
export type ProcessMediaJobV1 = {
  version: 1;
  mediaAssetId: string;
  workspaceId: string;
};

export type ProcessMediaJobV2 = {
  version: 2;
  mediaAssetId: string;
  workspaceId: string;
  generation: number;
};

export type ProcessMediaJob = ProcessMediaJobV1 | ProcessMediaJobV2;
export const postStatuses = [
  'DRAFT',
  'SCHEDULED',
  'WAITING_MEDIA',
  'QUEUED',
  'PUBLISHING',
  'PUBLISH_UNKNOWN',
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
  coverPhotoAssetId: z.string().min(1).nullable().optional(),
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
export const postCalendarQuerySchema = z.object({
  from: z.string().datetime(),
  to: z.string().datetime(),
  pageId: z.string().optional(),
  status: z.enum(postStatuses).optional(),
});
export const postHistoryQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  pageId: z.string().optional(),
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
  canAnalyze: boolean;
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
export const canAnalyzePage = (tasks: readonly string[]) =>
  tasks.includes('ANALYZE') || tasks.includes('MANAGE') || tasks.includes('ADMINISTER');

export const analyticsPeriods = [7, 28, 90] as const;
export type AnalyticsPeriod = (typeof analyticsPeriods)[number];

export const analyticsSyncStatuses = [
  'PENDING',
  'RUNNING',
  'SUCCEEDED',
  'PARTIAL',
  'FAILED',
] as const;
export type AnalyticsSyncStatus = (typeof analyticsSyncStatuses)[number];

export const analyticsSyncTriggers = [
  'MANUAL',
  'SCHEDULED',
  'INITIAL_BACKFILL',
] as const;
export type AnalyticsSyncTrigger = (typeof analyticsSyncTriggers)[number];

export const analyticsSyncRequestSchema = z.object({
  pageId: z.string().min(1).optional(),
});
export type AnalyticsSyncRequestInput = z.infer<typeof analyticsSyncRequestSchema>;

export const analyticsAvailabilityStates = [
  'AVAILABLE',
  'MISSING_READ_INSIGHTS',
  'MISSING_ANALYZE_TASK',
  'ACCESS_LOST',
  'TOKEN_ERROR',
  'NO_DATA',
] as const;
export type AnalyticsAvailabilityState = (typeof analyticsAvailabilityStates)[number];

export function canUseFacebookAnalytics(params: {
  grantedTasks: readonly string[];
  grantedScopes: readonly string[];
}): boolean {
  const hasTask =
    params.grantedTasks.includes('ANALYZE') ||
    params.grantedTasks.includes('MANAGE') ||
    params.grantedTasks.includes('ADMINISTER');
  const hasScope = params.grantedScopes.includes('read_insights');
  return hasTask && hasScope;
}

export function resolveAnalyticsAvailability(params: {
  accessStatus: string;
  grantedTasks: readonly string[];
  grantedScopes: readonly string[];
}): AnalyticsAvailabilityState {
  if (params.accessStatus === 'ACCESS_LOST') return 'ACCESS_LOST';
  if (params.accessStatus === 'TOKEN_ERROR') return 'TOKEN_ERROR';
  const hasScope = params.grantedScopes.includes('read_insights');
  if (!hasScope) return 'MISSING_READ_INSIGHTS';
  const hasTask =
    params.grantedTasks.includes('ANALYZE') ||
    params.grantedTasks.includes('MANAGE') ||
    params.grantedTasks.includes('ADMINISTER');
  if (!hasTask) return 'MISSING_ANALYZE_TASK';
  return 'AVAILABLE';
}

export type AnalyticsSyncStatusDto = {
  id: string;
  status: AnalyticsSyncStatus;
  trigger: AnalyticsSyncTrigger;
  requestedPageId: string | null;
  progress: {
    total: number;
    processed: number;
    succeeded: number;
    partial: number;
    failed: number;
    percent: number;
  };
  counts: {
    followersSucceeded: number;
    postsSucceeded: number;
    viewsSucceeded: number;
  };
  errorSummary?: any;
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  heartbeatAt: string | null;
};

export const analyticsQuerySchema = z.object({
  days: z.coerce
    .number()
    .pipe(z.union([z.literal(7), z.literal(28), z.literal(90)]))
    .default(28),
  pageId: z.string().min(1).optional(),
});
export type AnalyticsQueryInput = z.infer<typeof analyticsQuerySchema>;

export type AnalyticsDailyViewDto = {
  date: string;
  views: number;
};

export type AnalyticsPageSummaryDto = {
  id: string;
  facebookPageId: string;
  name: string;
  pictureUrl: string | null;
  analyticsAvailable: boolean;
  analyticsAvailability?: AnalyticsAvailabilityState;
  followersCurrent: number | null;
  publications: number;
  likes: number;
  comments: number;
  views: number;
  lastCollectedAt: string | null;
  analyticsLastSyncedAt?: string | null;
};

export type AnalyticsDashboardDto = {
  range: {
    days: 7 | 28 | 90;
    from: string;
    to: string;
  };
  generatedAt: string;
  freshness: {
    lastCollectedAt: string | null;
    stale: boolean;
    freshPages?: number;
    stalePages?: number;
  };
  totals: {
    followersCurrent: number;
    publications: number;
    likes: number;
    comments: number;
    views: number;
  };
  viewsDaily: AnalyticsDailyViewDto[];
  pages: AnalyticsPageSummaryDto[];
};

export type PublishMediaJobV1 = { version: 1; postId: string; revision: number };
export type MetaErrorCategory =
  'AUTH' | 'PERMISSION' | 'RATE_LIMIT' | 'VALIDATION' | 'TRANSIENT' | 'UNKNOWN' | 'AMBIGUOUS_WRITE';

export type MetaApiError = {
  category: MetaErrorCategory;
  code?: string | undefined;
  subcode?: string | undefined;
  isTransient: boolean;
  userMessage: string;
  providerRequestId?: string | undefined;
};

export function classifyMetaError(params: {
  status?: number;
  code?: number | string;
  subcode?: number | string;
  isTransient?: boolean;
  isTimeout?: boolean;
  method?: string;
  message?: string;
  providerRequestId?: string;
}): MetaApiError {
  const codeNum = Number(params.code);
  const statusNum = params.status ?? 0;
  const isPost = (params.method ?? 'GET').toUpperCase() === 'POST';

  if (params.isTimeout || (isPost && (statusNum === 0 || statusNum >= 500))) {
    return {
      category: 'AMBIGUOUS_WRITE',
      code: String(params.code ?? 'AMBIGUOUS_WRITE'),
      subcode: params.subcode ? String(params.subcode) : undefined,
      isTransient: false,
      userMessage:
        'La conexión con Meta se interrumpió durante el envío. Se requiere reconciliación antes de reintentar.',
      providerRequestId: params.providerRequestId,
    };
  }

  const isAuth = statusNum === 401 || codeNum === 190;
  if (isAuth) {
    return {
      category: 'AUTH',
      code: String(params.code ?? statusNum),
      subcode: params.subcode ? String(params.subcode) : undefined,
      isTransient: false,
      userMessage: 'Reconecta Facebook para renovar el acceso.',
      providerRequestId: params.providerRequestId,
    };
  }

  const isPermission =
    statusNum === 403 || codeNum === 10 || codeNum === 200 || codeNum === 298 || codeNum === 803;
  if (isPermission) {
    return {
      category: 'PERMISSION',
      code: String(params.code ?? statusNum),
      subcode: params.subcode ? String(params.subcode) : undefined,
      isTransient: false,
      userMessage: 'Esta Page ya no concede permiso para realizar esta acción.',
      providerRequestId: params.providerRequestId,
    };
  }

  const isRateLimit =
    statusNum === 429 || codeNum === 4 || codeNum === 17 || codeNum === 32 || codeNum === 613;
  if (isRateLimit) {
    return {
      category: 'RATE_LIMIT',
      code: String(params.code ?? statusNum),
      subcode: params.subcode ? String(params.subcode) : undefined,
      isTransient: true,
      userMessage: 'Meta limitó temporalmente las solicitudes; volveremos a intentarlo.',
      providerRequestId: params.providerRequestId,
    };
  }

  if (params.isTransient || statusNum >= 500) {
    return {
      category: 'TRANSIENT',
      code: String(params.code ?? statusNum),
      subcode: params.subcode ? String(params.subcode) : undefined,
      isTransient: true,
      userMessage: 'Fallo temporal en los servidores de Meta. Reintentando...',
      providerRequestId: params.providerRequestId,
    };
  }

  if (statusNum >= 400 && statusNum < 500) {
    return {
      category: 'VALIDATION',
      code: String(params.code ?? statusNum),
      subcode: params.subcode ? String(params.subcode) : undefined,
      isTransient: false,
      userMessage:
        params.message || 'Meta rechazó la solicitud. Revisa el contenido y vuelve a intentarlo.',
      providerRequestId: params.providerRequestId,
    };
  }

  return {
    category: 'UNKNOWN',
    code: String(params.code ?? statusNum),
    subcode: params.subcode ? String(params.subcode) : undefined,
    isTransient: false,
    userMessage: params.message || 'Ocurrió un error inesperado al comunicarse con Meta.',
    providerRequestId: params.providerRequestId,
  };
}

export function normalizeFacebookPermalink(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;

  if (value.startsWith('/')) {
    value = `https://www.facebook.com${value}`;
  }

  if (/^(?:www\.)?facebook\.com\//i.test(value)) {
    value = `https://${value}`;
  }

  if (/^fb\.watch\//i.test(value)) {
    value = `https://${value}`;
  }

  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') {
      return null;
    }

    const host = url.hostname.toLowerCase();
    const allowed =
      host === 'facebook.com' || host.endsWith('.facebook.com') || host === 'fb.watch';

    if (!allowed) return null;

    return url.toString();
  } catch {
    return null;
  }
}

export const outboxEventStatuses = ['PENDING', 'PROCESSING', 'PUBLISHED', 'FAILED'] as const;
export type OutboxEventStatus = (typeof outboxEventStatuses)[number];

export const outboxEventTypes = [
  'POST_PUBLISH',
  'POST_COMMENT',
  'POST_CANCEL',
  'MEDIA_PROCESS',
  'POST_MEDIA_CHECK',
  'MEDIA_CLEANUP',
] as const;
export type OutboxEventType = (typeof outboxEventTypes)[number];

export interface PostPublishPayload {
  postId: string;
  revision: number;
  scheduledFor: string | null;
}

export interface PostCommentPayload {
  postId: string;
  revision: number;
}

export interface PostCancelPayload {
  postId: string;
  revision: number;
}

export interface MediaProcessPayload {
  mediaAssetId: string;
  workspaceId: string;
  generation?: number;
}

export interface PostMediaCheckPayload {
  postId: string;
  revision: number;
  round: number;
}

export interface MediaCleanupPayload {
  mediaAssetId: string;
  rawKey?: string | null;
  processedKey?: string | null;
  thumbnailKey?: string | null;
  deleteThumbnail?: boolean;
}

export type OutboxPayload =
  | PostPublishPayload
  | PostCommentPayload
  | PostCancelPayload
  | MediaProcessPayload
  | PostMediaCheckPayload
  | MediaCleanupPayload;

export const jobIds = {
  processMedia: (mediaAssetId: string, generation?: number) =>
    generation !== undefined
      ? `media-process-${mediaAssetId}-${generation}`
      : `media-process-${mediaAssetId}`,

  publish: (postId: string, revision: number) => `publish-${postId}-${revision}`,
  process: (postId: string, revision: number) => `process-${postId}-${revision}`,
  comment: (postId: string, revision: number) => `comment-${postId}-${revision}`,
  metaCheck: (postId: string, revision: number, round: number) =>
    `meta-check-${postId}-${revision}-${round}`,
  mediaCleanup: (mediaAssetId: string) => `media-cleanup-${mediaAssetId}`,
};

export const outboxKeys = {
  publish: (postId: string, revision: number) => `post-publish:${postId}:rev:${revision}`,
  comment: (postId: string, revision: number) => `post-comment:${postId}:rev:${revision}`,
  cancel: (postId: string, revision: number) => `post-cancel:${postId}:rev:${revision}`,
  mediaProcess: (mediaAssetId: string, generation?: number) =>
    generation !== undefined
      ? `media-process:${mediaAssetId}:gen:${generation}`
      : `media-process:${mediaAssetId}`,
  metaCheck: (postId: string, revision: number, round: number) =>
    `post-media-check:${postId}:rev:${revision}:round:${round}`,
  mediaCleanup: (mediaAssetId: string) => `media-cleanup:${mediaAssetId}`,
};

export function nextMetaCheckDelayMs(elapsedMs: number): number {
  if (elapsedMs < 5 * 60_000) {
    return 20_000;
  }
  if (elapsedMs < 15 * 60_000) {
    return 60_000;
  }
  if (elapsedMs < 60 * 60_000) {
    return 5 * 60_000;
  }
  return 10 * 60_000;
}

export type MediaPreviewInput = {
  type: (typeof mediaTypes)[number];
  status: (typeof mediaStatuses)[number];
  storageKey?: string | null;
  rawStorageKey?: string | null;
  processedStorageKey?: string | null;
  thumbnailStorageKey?: string | null;
};

export function resolvePreviewKey(media: MediaPreviewInput): string | null {
  if (media.type === 'VIDEO') {
    if (media.status === 'VALIDATED' && media.thumbnailStorageKey) {
      return media.thumbnailStorageKey;
    }
    return null;
  }

  return (
    media.thumbnailStorageKey ??
    media.processedStorageKey ??
    media.rawStorageKey ??
    media.storageKey ??
    null
  );
}
