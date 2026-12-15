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
  isAiGenerated: z.boolean().default(false),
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
export const updatePostSchema = createPostSchema.omit({ isAiGenerated: true }).partial().extend({
  isAiGenerated: z.boolean().optional(),
});
export const reelsQuotaQuerySchema = z.object({
  scheduledFor: z.string().datetime().optional(),
});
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

export const REEL_DAILY_QUOTA = 30;
export const REEL_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
export const REEL_MIN_DURATION_SEC = 3;
export const REEL_MAX_DURATION_SEC = 90;
export const REEL_MIN_WIDTH = 540;
export const REEL_MIN_HEIGHT = 960;
export const REEL_MIN_FPS = 24;
export const REEL_MAX_FPS = 60;
export const REEL_ASPECT_RATIO = 9 / 16;
export const REEL_ASPECT_RATIO_TOLERANCE = 0.02;

export type ReelVideoMetadataInput = {
  type?: string | null;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  durationSec?: number | null;
  fps?: number | null;
};

export type ReelValidationResult = { valid: true } | { valid: false; reason: string; code: string };

export function validateReelVideoMetadata(input: ReelVideoMetadataInput): ReelValidationResult {
  if (input.type && input.type !== 'VIDEO') {
    return {
      valid: false,
      code: 'REEL_REQUIRES_VIDEO',
      reason:
        'La declaración de IA mediante esta función solo está disponible para vídeos compatibles con Reels.',
    };
  }

  const width = input.width ?? null;
  const height = input.height ?? null;
  if (!width || !height || width <= 0 || height <= 0) {
    return {
      valid: false,
      code: 'REEL_METADATA_MISSING',
      reason:
        'No se pudo determinar la resolución del vídeo para validar los requisitos de Reel (mínimo 540×960, relación 9:16).',
    };
  }

  const ratio = width / height;
  if (Math.abs(ratio - REEL_ASPECT_RATIO) > REEL_ASPECT_RATIO_TOLERANCE) {
    return {
      valid: false,
      code: 'REEL_INVALID_ASPECT_RATIO',
      reason: `El vídeo debe tener relación de aspecto 9:16 para publicarse como Reel (actual: ${width}×${height}).`,
    };
  }

  if (width < REEL_MIN_WIDTH || height < REEL_MIN_HEIGHT) {
    return {
      valid: false,
      code: 'REEL_RESOLUTION_TOO_LOW',
      reason: `La resolución mínima para Reels es ${REEL_MIN_WIDTH}×${REEL_MIN_HEIGHT} px (actual: ${width}×${height} px).`,
    };
  }

  const durationSec =
    typeof input.durationSec === 'number' && Number.isFinite(input.durationSec)
      ? input.durationSec
      : typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
        ? input.durationMs / 1000
        : null;

  if (durationSec === null || durationSec <= 0) {
    return {
      valid: false,
      code: 'REEL_METADATA_MISSING',
      reason:
        'No se pudo determinar la duración del vídeo para validar los requisitos de Reel (3 a 90 segundos).',
    };
  }

  if (durationSec < REEL_MIN_DURATION_SEC || durationSec > REEL_MAX_DURATION_SEC) {
    return {
      valid: false,
      code: 'REEL_INVALID_DURATION',
      reason: `La duración del Reel debe estar entre ${REEL_MIN_DURATION_SEC} y ${REEL_MAX_DURATION_SEC} segundos (actual: ${durationSec.toFixed(1)} s).`,
    };
  }

  if (typeof input.fps === 'number' && Number.isFinite(input.fps)) {
    if (input.fps < REEL_MIN_FPS || input.fps > REEL_MAX_FPS) {
      return {
        valid: false,
        code: 'REEL_INVALID_FPS',
        reason: `La velocidad de fotogramas del Reel debe estar entre ${REEL_MIN_FPS} y ${REEL_MAX_FPS} fps (actual: ${input.fps} fps).`,
      };
    }
  } else {
    return {
      valid: false,
      code: 'REEL_METADATA_MISSING',
      reason:
        'No se pudo determinar los fotogramas por segundo (fps) del vídeo para validar los requisitos de Reel (24 a 60 fps).',
    };
  }

  return { valid: true };
}

export const AI_REEL_QUOTA_ACTIVE_STATUSES = [
  'SCHEDULED',
  'WAITING_MEDIA',
  'QUEUED',
  'PUBLISHING',
  'PUBLISH_UNKNOWN',
  'PROCESSING_MEDIA',
  'PUBLISHED',
  'COMMENT_PENDING',
  'COMMENT_FAILED',
  'COMPLETED',
] as const;

export function countAiReelsInRolling24hWindow(
  existingTimestamps: readonly Date[],
  targetTime: Date,
): { used: number; remaining: number; exceeded: boolean } {
  const targetMs = targetTime.getTime();
  const points = existingTimestamps
    .map((d) => d.getTime())
    .filter((ms) => Number.isFinite(ms) && Math.abs(ms - targetMs) <= REEL_QUOTA_WINDOW_MS)
    .sort((a, b) => a - b);

  if (points.length === 0) {
    return { used: 0, remaining: REEL_DAILY_QUOTA, exceeded: false };
  }

  // Candidate window starts that contain targetMs: [targetMs - 24h, targetMs]
  const candidateStarts = new Set<number>([targetMs - REEL_QUOTA_WINDOW_MS, targetMs]);
  for (const p of points) {
    if (p >= targetMs - REEL_QUOTA_WINDOW_MS && p <= targetMs) {
      candidateStarts.add(p);
    }
    const startFromEnd = p - REEL_QUOTA_WINDOW_MS;
    if (startFromEnd >= targetMs - REEL_QUOTA_WINDOW_MS && startFromEnd <= targetMs) {
      candidateStarts.add(startFromEnd);
    }
  }

  let maxUsed = 0;
  for (const start of candidateStarts) {
    const end = start + REEL_QUOTA_WINDOW_MS;
    if (targetMs < start || targetMs > end) continue;
    let count = 0;
    for (const p of points) {
      if (p >= start && p <= end) {
        count++;
      }
    }
    if (count > maxUsed) {
      maxUsed = count;
    }
  }

  const remaining = Math.max(0, REEL_DAILY_QUOTA - maxUsed);
  return {
    used: maxUsed,
    remaining,
    exceeded: maxUsed >= REEL_DAILY_QUOTA,
  };
}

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

export const analyticsSyncTriggers = ['MANUAL', 'SCHEDULED', 'INITIAL_BACKFILL'] as const;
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
  providerMessage?: string | undefined;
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

export function parseCompositeFacebookId(id: string): { prefix: string; objectId: string } | null {
  const match = /^(\d+)_(\d+)$/.exec(id.trim());
  if (!match || !match[1] || !match[2]) return null;
  return {
    prefix: match[1],
    objectId: match[2],
  };
}

export function formatFacebookPagePostId(
  facebookPageId: string | null | undefined,
  rawPostId: string | null | undefined,
): string | null {
  const postId = rawPostId?.trim();
  if (!postId) return null;
  if (postId.includes('_')) return postId;
  const pageId = facebookPageId?.trim();
  return pageId ? `${pageId}_${postId}` : postId;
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

export const commentPostsQuerySchema = z.object({
  pageId: z.string().min(1),
  after: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const commentsQuerySchema = z.object({
  pageId: z.string().min(1),
  postId: z.string().min(1),
  after: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

export const replyToCommentSchema = z.object({
  pageId: z.string().min(1),
  message: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 1, 'El comentario no puede estar vacío.')
    .refine((v) => v.length <= 2000, 'El comentario no puede superar los 2000 caracteres.'),
});

export const setCommentHiddenSchema = z.object({
  pageId: z.string().min(1),
  isHidden: z.boolean(),
});

export const deleteCommentQuerySchema = z.object({
  pageId: z.string().min(1),
});

export type CommentPagePostDto = {
  id: string;
  message: string;
  createdTime: string;
  fullPicture: string | null;
  permalinkUrl: string | null;
  commentCount: number;
};

export type CommentAuthorDto = {
  id: string | null;
  name: string;
  pictureUrl: string | null;
};

export type FacebookCommentDto = {
  id: string;
  message: string;
  createdTime: string;
  likeCount: number;
  commentCount: number;
  isHidden: boolean;
  author: CommentAuthorDto;
};

export type CommentPostsPageDto = {
  data: CommentPagePostDto[];
  nextCursor: string | null;
};

export type PostCommentsPageDto = {
  data: FacebookCommentDto[];
  nextCursor: string | null;
};
