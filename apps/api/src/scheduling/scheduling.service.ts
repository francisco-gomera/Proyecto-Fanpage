import { ConflictException, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import type IORedis from 'ioredis';
import { jobIds, type PublishMediaJobV1 } from '@fanpage/contracts';
import { createRedisClient } from '../common/redis-client';

@Injectable()
export class SchedulingService implements OnModuleDestroy {
  private connection: IORedis;
  private queue: Queue<PublishMediaJobV1>;

  constructor() {
    this.connection = createRedisClient(process.env.REDIS_URL || 'redis://localhost:6379', {
      label: 'SchedulingService',
    });
    this.queue = new Queue<PublishMediaJobV1>('facebook-publishing', {
      connection: this.connection,
    });
  }

  async assertRetryAvailable(postId: string, revision: number, step: 'publish' | 'comment') {
    const job = await this.queue.getJob(jobIds[step](postId, revision));
    if (!job) return;
    const state = await job.getState();
    if (['active', 'waiting', 'delayed', 'prioritized', 'waiting-children'].includes(state)) {
      throw new ConflictException(
        'Ya hay un intento en curso o un reintento automático pendiente. Espera y actualiza el estado.',
      );
    }
  }

  async cancel(postId: string, revision: number) {
    const job = await this.queue.getJob(jobIds.publish(postId, revision));
    if (job) await job.remove().catch(() => {});
  }

  async onModuleDestroy() {
    await this.queue.close();
    await this.connection.quit();
  }
}
