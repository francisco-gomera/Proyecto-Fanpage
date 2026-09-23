import { ConflictException, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { jobIds, type PublishMediaJobV1 } from '@fanpage/contracts';

@Injectable()
export class SchedulingService implements OnModuleDestroy {
  private connection = new IORedis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  private queue = new Queue<PublishMediaJobV1>('facebook-publishing', {
    connection: this.connection,
  });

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

  async enqueue(postId: string, revision: number, scheduledFor: Date | null) {
    const delay = Math.max(0, (scheduledFor?.getTime() ?? Date.now()) - Date.now());
    const existingJob = await this.queue.getJob(jobIds.publish(postId, revision));
    if (existingJob) {
      await existingJob.remove().catch(() => {});
    }
    await this.queue.add(
      'publish-media',
      { version: 1, postId, revision },
      {
        jobId: jobIds.publish(postId, revision),
        delay,
        priority: 1,
        attempts: 3,
        backoff: { type: 'exponential', delay: 8000 },
        removeOnComplete: { age: 86400, count: 1000 },
        removeOnFail: { age: 86400, count: 1000 },
      },
    );
  }

  async cancel(postId: string, revision: number) {
    const job = await this.queue.getJob(jobIds.publish(postId, revision));
    if (job) await job.remove().catch(() => {});
  }

  async enqueueComment(postId: string, revision: number) {
    const existingJob = await this.queue.getJob(jobIds.comment(postId, revision));
    if (existingJob) {
      await existingJob.remove().catch(() => {});
    }
    await this.queue.add(
      'publish-first-comment',
      { version: 1, postId, revision },
      {
        jobId: jobIds.comment(postId, revision),
        priority: 3,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { age: 86400, count: 1000 },
        removeOnFail: { age: 86400, count: 1000 },
      },
    );
  }

  async onModuleDestroy() {
    await this.queue.close();
    await this.connection.quit();
  }
}
