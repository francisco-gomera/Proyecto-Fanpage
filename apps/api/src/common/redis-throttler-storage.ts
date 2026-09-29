import { Injectable, OnModuleDestroy } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type IORedis from 'ioredis';
import { createRedisClient } from './redis-client';

export interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage, OnModuleDestroy {
  private redis: IORedis | null = null;
  private fallbackStore = new Map<
    string,
    { totalHits: number; expiresAt: number; blockedUntil: number }
  >();

  constructor() {
    if (process.env.REDIS_URL) {
      try {
        this.redis = createRedisClient(process.env.REDIS_URL, {
          lazyConnect: true,
          label: 'RedisThrottlerStorage',
        });
        this.redis.connect().catch((err) => {
          console.warn(
            '[RedisThrottlerStorage] Redis connection failed, falling back to memory store:',
            err.message,
          );
        });
      } catch {
        this.redis = null;
      }
    }
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    if (!this.redis || this.redis.status !== 'ready') {
      return this.incrementFallback(key, ttl, limit, blockDuration, throttlerName);
    }

    try {
      const redisKey = `throttle:${throttlerName}:${key}`;
      const blockKey = `throttle:block:${throttlerName}:${key}`;

      if (blockDuration > 0) {
        const blockTtl = await this.redis.pttl(blockKey);
        if (blockTtl > 0) {
          return {
            totalHits: limit + 1,
            timeToExpire: 0,
            isBlocked: true,
            timeToBlockExpire: Math.ceil(blockTtl / 1000),
          };
        }
      }

      const pipeline = this.redis.pipeline();
      pipeline.incr(redisKey);
      pipeline.pttl(redisKey);
      const results = await pipeline.exec();

      if (!results || results.length < 2) {
        return this.incrementFallback(key, ttl, limit, blockDuration, throttlerName);
      }

      const firstResult = results[0];
      const secondResult = results[1];
      if (!firstResult || !secondResult) {
        return this.incrementFallback(key, ttl, limit, blockDuration, throttlerName);
      }

      const totalHits = Number(firstResult[1]);
      let timeToExpire = Number(secondResult[1]);

      if (totalHits === 1 || timeToExpire === -1) {
        await this.redis.pexpire(redisKey, ttl);
        timeToExpire = ttl;
      }

      const isBlocked = blockDuration > 0 && totalHits > limit;
      if (isBlocked) {
        await this.redis.psetex(blockKey, blockDuration, '1');
      }

      return {
        totalHits,
        timeToExpire: Math.max(0, Math.ceil(timeToExpire / 1000)),
        isBlocked,
        timeToBlockExpire: isBlocked ? Math.ceil(blockDuration / 1000) : 0,
      };
    } catch {
      return this.incrementFallback(key, ttl, limit, blockDuration, throttlerName);
    }
  }

  private incrementFallback(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): ThrottlerStorageRecord {
    const fullKey = `${throttlerName}:${key}`;
    const now = Date.now();
    const entry = this.fallbackStore.get(fullKey);

    if (entry && entry.blockedUntil > now) {
      return {
        totalHits: limit + 1,
        timeToExpire: 0,
        isBlocked: true,
        timeToBlockExpire: Math.ceil((entry.blockedUntil - now) / 1000),
      };
    }

    if (!entry || entry.expiresAt <= now) {
      this.fallbackStore.set(fullKey, {
        totalHits: 1,
        expiresAt: now + ttl,
        blockedUntil: 0,
      });
      return {
        totalHits: 1,
        timeToExpire: Math.ceil(ttl / 1000),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }

    entry.totalHits++;
    const isBlocked = blockDuration > 0 && entry.totalHits > limit;
    if (isBlocked) {
      entry.blockedUntil = now + blockDuration;
    }

    return {
      totalHits: entry.totalHits,
      timeToExpire: Math.ceil((entry.expiresAt - now) / 1000),
      isBlocked,
      timeToBlockExpire: isBlocked ? Math.ceil(blockDuration / 1000) : 0,
    };
  }

  async onModuleDestroy() {
    if (this.redis) {
      await this.redis.quit().catch(() => {});
    }
  }
}
