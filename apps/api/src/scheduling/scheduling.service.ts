import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { jobIds, type PublishMediaJobV1 } from '@fanpage/contracts';
@Injectable()
export class SchedulingService implements OnModuleDestroy {
  private connection = new IORedis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  private queue = new Queue<PublishMediaJobV1>('facebook-publishing', {
    connection: this.connection,
  });
  async enqueue(postId: string, revision: number, scheduledFor: Date | null) {
    const delay = Math.max(0, (scheduledFor?.getTime() ?? Date.now()) - Date.now());
    await this.queue.add(
      'publish-media',
      { version: 1, postId, revision },
      {
        jobId: jobIds.publish(postId, revision),
        delay,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { age: 86400, count: 1000 },
        removeOnFail: false,
      },
    );
  }
  async cancel(postId: string, revision: number) {
    const job = await this.queue.getJob(jobIds.publish(postId, revision));
    if (job) await job.remove();
  }
  async enqueueComment(postId: string, revision: number) {
    await this.queue.add(
      'publish-first-comment',
      { version: 1, postId, revision },
      {
        jobId: jobIds.comment(postId, revision),
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { age: 86400, count: 1000 },
        removeOnFail: false,
      },
    );
  }
  async onModuleDestroy() {
    await this.queue.close();
    await this.connection.quit();
  }
}
