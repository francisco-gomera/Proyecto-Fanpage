import {
  Inject,
  Injectable,
  OnModuleDestroy,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import type IORedis from 'ioredis';
import { PrismaService } from '../common/prisma.service';
import { createRedisClient } from '../common/redis-client';

export interface HealthCheckResult {
  status: 'ok' | 'error';
  timestamp: string;
  uptime: number;
  checks: {
    database: { status: 'up' | 'down'; latencyMs?: number; error?: string };
    redis: { status: 'up' | 'down'; latencyMs?: number; error?: string };
  };
}

@Injectable()
export class HealthService implements OnModuleDestroy {
  private redis: IORedis | null = null;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional() redisClient?: IORedis,
  ) {
    if (redisClient) {
      this.redis = redisClient;
    } else if (process.env.REDIS_URL) {
      try {
        this.redis = createRedisClient(process.env.REDIS_URL, {
          lazyConnect: true,
          connectTimeout: 2000,
          label: 'HealthService',
        });
        this.redis.connect().catch((err) => {
          console.warn('[HealthService] Redis connection failed:', err.message);
        });
      } catch {
        this.redis = null;
      }
    }
  }

  checkLiveness() {
    return {
      status: 'ok' as const,
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    };
  }

  async checkReadiness(): Promise<HealthCheckResult> {
    const checks: HealthCheckResult['checks'] = {
      database: { status: 'down' },
      redis: { status: 'down' },
    };
    let isHealthy = true;

    // 1. Check PostgreSQL
    const dbStart = Date.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      checks.database = { status: 'up', latencyMs: Math.max(0, Date.now() - dbStart) };
    } catch (err) {
      isHealthy = false;
      checks.database = {
        status: 'down',
        error: err instanceof Error ? err.message : 'Database check failed',
      };
    }

    // 2. Check Redis
    const redisStart = Date.now();
    try {
      if (!this.redis) throw new Error('Redis client not configured');
      const pong = await Promise.race([
        this.redis.ping(),
        new Promise<string>((_, reject) =>
          setTimeout(() => reject(new Error('Redis ping timeout')), 2000),
        ),
      ]);
      if (pong === 'PONG') {
        checks.redis = { status: 'up', latencyMs: Math.max(0, Date.now() - redisStart) };
      } else {
        throw new Error(`Unexpected ping response: ${pong}`);
      }
    } catch (err) {
      isHealthy = false;
      checks.redis = {
        status: 'down',
        error: err instanceof Error ? err.message : 'Redis check failed',
      };
    }

    const response: HealthCheckResult = {
      status: isHealthy ? 'ok' : 'error',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      checks,
    };

    if (!isHealthy) {
      throw new ServiceUnavailableException(response);
    }

    return response;
  }

  async onModuleDestroy() {
    if (this.redis) {
      await this.redis.quit().catch(() => {});
    }
  }
}
