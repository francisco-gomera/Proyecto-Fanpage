import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@fanpage/database';
import type { OutboxEventType, OutboxPayload } from '@fanpage/contracts';
import type IORedis from 'ioredis';
import { PrismaService } from '../common/prisma.service';
import { createRedisClient } from '../common/redis-client';

@Injectable()
export class OutboxService implements OnModuleDestroy {
  private redis: IORedis | null = null;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {
    if (process.env.REDIS_URL) {
      try {
        this.redis = createRedisClient(process.env.REDIS_URL, {
          lazyConnect: true,
          label: 'OutboxService',
        });
        this.redis.connect().catch((err) => {
          console.warn('[OutboxService] Redis connection failed:', err.message);
        });
      } catch {
        this.redis = null;
      }
    }
  }

  async createEvent<T extends OutboxPayload>(
    tx: Prisma.TransactionClient | PrismaClient,
    params: {
      eventType: OutboxEventType;
      aggregateType: string;
      aggregateId: string;
      payload: T;
      scheduledFor?: Date | null;
    },
  ) {
    return tx.outboxEvent.create({
      data: {
        eventType: params.eventType,
        aggregateType: params.aggregateType,
        aggregateId: params.aggregateId,
        payload: params.payload as any,
        scheduledFor: params.scheduledFor ?? new Date(),
        status: 'PENDING',
      },
    });
  }

  notifyRelay() {
    if (this.redis) {
      this.redis.publish('outbox:notify', '1').catch(() => {});
    }
  }

  async onModuleDestroy() {
    if (this.redis) {
      await this.redis.quit().catch(() => {});
    }
  }
}
