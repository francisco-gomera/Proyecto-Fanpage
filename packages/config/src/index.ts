import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const currentDir =
  typeof __dirname !== 'undefined' ? __dirname : dirname(fileURLToPath(import.meta.url));

function loadEnv() {
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../../.env'),
    resolve(currentDir, '../../../.env'),
    resolve(currentDir, '../../../../.env'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      try {
        process.loadEnvFile(candidate);
        break;
      } catch {
        // Continúa con la siguiente ubicación posible del archivo de entorno.
      }
    }
  }
}

loadEnv();

const bool = z
  .string()
  .optional()
  .transform((value) => value === 'true');
export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    WEB_URL: z.string().min(1).default('http://localhost:3000'),
    ALLOWED_ORIGINS: z.string().optional(),
    API_URL: z.string().url().default('http://localhost:4000'),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    SESSION_SECRET: z.string().min(32).default('00000000000000000000000000000000'),
    SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(604800),
    META_APP_ID: z.string().min(1).default('none'),
    META_APP_SECRET: z.string().min(1).default('none'),
    META_LOGIN_CONFIGURATION_ID: z.string().min(1).default('none'),
    META_GRAPH_API_VERSION: z
      .string()
      .regex(/^v\d+\.\d+$/)
      .default('v26.0'),
    META_REELS_GRAPH_API_VERSION: z
      .string()
      .regex(/^v\d+\.\d+$/)
      .optional(),
    META_AI_REELS_ENABLED: z
      .string()
      .optional()
      .transform((value) => value !== 'false'),
    META_REDIRECT_URI: z.string().url().default('http://localhost:4000/v1/auth/meta/callback'),
    TOKEN_ENCRYPTION_KEY_V1: z.string().min(43),
    TOKEN_ENCRYPTION_ACTIVE_VERSION: z.coerce.number().int().positive().default(1),
    OBJECT_STORAGE_PROVIDER: z.enum(['s3', 'r2']).default('s3'),
    OBJECT_STORAGE_ENDPOINT: z.string().url().optional(),
    OBJECT_STORAGE_REGION: z.string().default('auto'),
    OBJECT_STORAGE_BUCKET: z.string().min(1),
    OBJECT_STORAGE_ACCESS_KEY_ID: z.string().min(1),
    OBJECT_STORAGE_SECRET_ACCESS_KEY: z.string().min(1),
    OBJECT_STORAGE_FORCE_PATH_STYLE: bool,
    MEDIA_MAX_IMAGE_BYTES: z.coerce
      .number()
      .positive()
      .default(10 * 1024 * 1024),
    MEDIA_MAX_VIDEO_BYTES: z.coerce
      .number()
      .positive()
      .default(50 * 1024 * 1024),
    MIN_SCHEDULE_LEAD_SECONDS: z.coerce.number().nonnegative().default(60),
    MAINTENANCE_INTERVAL_MS: z.coerce.number().positive().default(300000),
    PUBLISH_WORKER_CONCURRENCY: z.coerce.number().positive().default(5),
    MEDIA_WORKER_CONCURRENCY: z.coerce.number().positive().default(1),
    MEDIA_JOB_LOCK_DURATION_MS: z.coerce.number().positive().default(300000),
    MEDIA_JOB_MAX_STALLED_COUNT: z.coerce.number().positive().default(2),
    FFMPEG_THREADS: z.coerce.number().positive().default(1),
    FFMPEG_PRESET: z.string().default('veryfast'),
    FFMPEG_CRF: z.string().default('23'),
    VIDEO_SMART_PROCESSING_ENABLED: z
      .string()
      .optional()
      .transform((value) => value !== 'false'),
    MEDIA_PROCESSING_LEASE_MS: z.coerce.number().int().positive().default(600000),
    MEDIA_LEASE_HEARTBEAT_MS: z.coerce.number().int().positive().default(60000),
    FFMPEG_TIMEOUT_MS: z.coerce.number().int().positive().default(900000),
    META_READ_TIMEOUT_MS: z.coerce.number().positive().default(20000),
    META_INSIGHTS_VIEWS_METRIC: z.string().default('page_media_view'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    SENTRY_DSN: z.string().optional(),
  })
  .refine((data) => data.MEDIA_LEASE_HEARTBEAT_MS < data.MEDIA_PROCESSING_LEASE_MS, {
    message: 'MEDIA_LEASE_HEARTBEAT_MS must be less than MEDIA_PROCESSING_LEASE_MS',
    path: ['MEDIA_LEASE_HEARTBEAT_MS'],
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (
        data.SESSION_SECRET === '00000000000000000000000000000000' ||
        data.SESSION_SECRET.toLowerCase().includes('placeholder')
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SESSION_SECRET'],
          message: 'SESSION_SECRET must not be a placeholder in production',
        });
      }
      if (data.META_APP_ID === 'none' || !data.META_APP_ID.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['META_APP_ID'],
          message: 'META_APP_ID cannot be "none" in production',
        });
      }
      if (data.META_APP_SECRET === 'none' || !data.META_APP_SECRET.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['META_APP_SECRET'],
          message: 'META_APP_SECRET cannot be "none" in production',
        });
      }
      if (data.META_LOGIN_CONFIGURATION_ID === 'none' || !data.META_LOGIN_CONFIGURATION_ID.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['META_LOGIN_CONFIGURATION_ID'],
          message: 'META_LOGIN_CONFIGURATION_ID cannot be "none" in production',
        });
      }

      const rawWebUrl = process.env.WEB_URL;
      const rawAllowedOrigins = process.env.ALLOWED_ORIGINS;

      if (!rawWebUrl && !rawAllowedOrigins) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['WEB_URL'],
          message:
            'WEB_URL or ALLOWED_ORIGINS must be configured in production with your HTTPS frontend domain (e.g. https://yourdomain.com)',
        });
      } else {
        const origins = getAllowedOrigins(data);
        for (const origin of origins) {
          if (/localhost|127\.0\.0\.1/i.test(origin)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['WEB_URL'],
              message: `WEB_URL/ALLOWED_ORIGINS cannot contain localhost in production: ${origin}`,
            });
          }
          if (!origin.startsWith('https://')) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['WEB_URL'],
              message: `Production origins must use HTTPS: ${origin}`,
            });
          }
        }
      }

      if (process.env.API_URL) {
        if (/localhost|127\.0\.0\.1/i.test(data.API_URL)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['API_URL'],
            message: 'API_URL cannot contain localhost in production',
          });
        }
        if (!data.API_URL.startsWith('https://')) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['API_URL'],
            message: 'API_URL must use HTTPS in production',
          });
        }
      }
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;
export const parseServerEnv = (env: NodeJS.ProcessEnv): ServerEnv => {
  loadEnv();
  return serverEnvSchema.parse(env);
};

export const workerEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    TOKEN_ENCRYPTION_KEY_V1: z.string().min(43),
    TOKEN_ENCRYPTION_ACTIVE_VERSION: z.coerce.number().int().positive().default(1),
    META_APP_SECRET: z.string().min(1).default('none'),
    META_GRAPH_API_VERSION: z
      .string()
      .regex(/^v\d+\.\d+$/)
      .default('v26.0'),
    META_REELS_GRAPH_API_VERSION: z
      .string()
      .regex(/^v\d+\.\d+$/)
      .optional(),
    META_AI_REELS_ENABLED: z
      .string()
      .optional()
      .transform((value) => value !== 'false'),
    OBJECT_STORAGE_PROVIDER: z.enum(['s3', 'r2']).default('s3'),
    OBJECT_STORAGE_ENDPOINT: z.string().url().optional(),
    OBJECT_STORAGE_REGION: z.string().default('auto'),
    OBJECT_STORAGE_BUCKET: z.string().min(1),
    OBJECT_STORAGE_ACCESS_KEY_ID: z.string().min(1),
    OBJECT_STORAGE_SECRET_ACCESS_KEY: z.string().min(1),
    OBJECT_STORAGE_FORCE_PATH_STYLE: bool,
    MEDIA_MAX_IMAGE_BYTES: z.coerce
      .number()
      .positive()
      .default(10 * 1024 * 1024),
    MEDIA_MAX_VIDEO_BYTES: z.coerce
      .number()
      .positive()
      .default(50 * 1024 * 1024),
    MIN_SCHEDULE_LEAD_SECONDS: z.coerce.number().nonnegative().default(60),
    MAINTENANCE_INTERVAL_MS: z.coerce.number().positive().default(300000),
    PUBLISH_WORKER_CONCURRENCY: z.coerce.number().positive().default(5),
    MEDIA_WORKER_CONCURRENCY: z.coerce.number().positive().default(1),
    MEDIA_JOB_LOCK_DURATION_MS: z.coerce.number().positive().default(300000),
    MEDIA_JOB_MAX_STALLED_COUNT: z.coerce.number().positive().default(2),
    FFMPEG_THREADS: z.coerce.number().positive().default(1),
    FFMPEG_PRESET: z.string().default('veryfast'),
    FFMPEG_CRF: z.string().default('23'),
    VIDEO_SMART_PROCESSING_ENABLED: z
      .string()
      .optional()
      .transform((value) => value !== 'false'),
    MEDIA_PROCESSING_LEASE_MS: z.coerce.number().int().positive().default(600000),
    MEDIA_LEASE_HEARTBEAT_MS: z.coerce.number().int().positive().default(60000),
    FFMPEG_TIMEOUT_MS: z.coerce.number().int().positive().default(900000),
    ANALYTICS_RUNNER_ENABLED: z
      .string()
      .optional()
      .transform((value) => value !== 'false'),
    ANALYTICS_RUNNER_POLL_MS: z.coerce.number().positive().default(5000),
    ANALYTICS_RUN_HEARTBEAT_MS: z.coerce.number().positive().default(60000),
    ANALYTICS_RUN_STALE_MS: z.coerce.number().positive().default(900000),
    ANALYTICS_AUTO_SYNC_ENABLED: bool,
    ANALYTICS_AUTO_SYNC_INTERVAL_MS: z.coerce.number().positive().default(21600000),
    ANALYTICS_SCHEDULER_CHECK_MS: z.coerce.number().positive().default(300000),
    ANALYTICS_SYNC_CONCURRENCY: z.coerce.number().positive().default(2),
    ANALYTICS_INCREMENTAL_DAYS: z.coerce.number().positive().default(7),
    ANALYTICS_DB_BATCH_SIZE: z.coerce.number().positive().default(500),
    ANALYTICS_PAGE_TIMEOUT_MS: z.coerce.number().positive().default(120000),
    META_READ_TIMEOUT_MS: z.coerce.number().positive().default(20000),
    META_INSIGHTS_VIEWS_METRIC: z.string().default('page_media_view'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    SENTRY_DSN: z.string().optional(),
  })
  .refine((data) => data.MEDIA_LEASE_HEARTBEAT_MS < data.MEDIA_PROCESSING_LEASE_MS, {
    message: 'MEDIA_LEASE_HEARTBEAT_MS must be less than MEDIA_PROCESSING_LEASE_MS',
    path: ['MEDIA_LEASE_HEARTBEAT_MS'],
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (data.META_APP_SECRET === 'none' || !data.META_APP_SECRET.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['META_APP_SECRET'],
          message: 'META_APP_SECRET cannot be "none" in production',
        });
      }
    }
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export const parseWorkerEnv = (env: NodeJS.ProcessEnv): WorkerEnv => {
  loadEnv();
  return workerEnvSchema.parse(env);
};

export function getAllowedOrigins(env: {
  WEB_URL: string;
  ALLOWED_ORIGINS?: string | undefined;
}): string[] {
  const list = [
    ...env.WEB_URL.split(','),
    ...(env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',') : []),
  ];
  return Array.from(
    new Set(list.map((url) => url.trim().replace(/\/+$/, '')).filter((url) => url.length > 0)),
  );
}

export function isAiReelsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.META_AI_REELS_ENABLED !== 'false';
}

export function getReelsGraphApiVersion(env: NodeJS.ProcessEnv = process.env): string {
  const version = env.META_REELS_GRAPH_API_VERSION?.trim() || env.META_GRAPH_API_VERSION?.trim();
  return version && /^v\d+\.\d+$/.test(version) ? version : 'v26.0';
}
