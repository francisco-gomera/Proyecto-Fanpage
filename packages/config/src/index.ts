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
    MEDIA_PROCESSING_LEASE_MS: z.coerce.number().int().positive().default(600000),
    MEDIA_LEASE_HEARTBEAT_MS: z.coerce.number().int().positive().default(60000),
    FFMPEG_TIMEOUT_MS: z.coerce.number().int().positive().default(900000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    SENTRY_DSN: z.string().optional(),
  })
  .refine((data) => data.MEDIA_LEASE_HEARTBEAT_MS < data.MEDIA_PROCESSING_LEASE_MS, {
    message: 'MEDIA_LEASE_HEARTBEAT_MS must be less than MEDIA_PROCESSING_LEASE_MS',
    path: ['MEDIA_LEASE_HEARTBEAT_MS'],
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;
export const parseServerEnv = (env: NodeJS.ProcessEnv): ServerEnv => {
  loadEnv();
  return serverEnvSchema.parse(env);
};

export function getAllowedOrigins(env: { WEB_URL: string; ALLOWED_ORIGINS?: string }): string[] {
  const list = [
    ...env.WEB_URL.split(','),
    ...(env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',') : []),
  ];
  return Array.from(
    new Set(list.map((url) => url.trim().replace(/\/+$/, '')).filter((url) => url.length > 0)),
  );
}
