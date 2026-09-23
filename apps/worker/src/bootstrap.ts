import { Agent, setGlobalDispatcher } from 'undici';
setGlobalDispatcher(
  new Agent({
    keepAliveTimeout: 15000,
    keepAliveMaxTimeout: 30000,
    connections: 50,
  }),
);
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import { parseServerEnv } from '@fanpage/config';
import { PrismaClient } from '@fanpage/database';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import type { PublishMediaJobV1 } from '@fanpage/contracts';
import { jobIds } from '@fanpage/contracts';
import { Processors } from './processors';
async function bootstrap() {
  parseServerEnv(process.env);
  const db = new PrismaClient();
  const connection = new IORedis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  const queue = new Queue<PublishMediaJobV1>('facebook-publishing', { connection });
  const processors = new Processors(db, queue);
  const worker = new Worker<PublishMediaJobV1>(
    'facebook-publishing',
    async (job) => {
      if (job.name === 'publish-media') return processors.publish(job);
      if (job.name === 'check-media-processing') return processors.checkVideo(job);
      if (job.name === 'publish-first-comment') return processors.comment(job);
      throw new Error(`Unknown job ${job.name}`);
    },
    { connection, concurrency: 15 },
  );
  const maintenance = new Queue('maintenance', { connection });
  const maintenanceWorker = new Worker(
    'maintenance',
    async (job) => {
      if (job.name !== 'reconcile-scheduled-posts') return;
      const overdue = await db.scheduledPost.findMany({
        where: { status: { in: ['SCHEDULED', 'QUEUED'] }, scheduledFor: { lte: new Date() } },
        select: { id: true, revision: true },
      });
      for (const post of overdue)
        await queue.add(
          'publish-media',
          { version: 1, postId: post.id, revision: post.revision },
          {
            jobId: jobIds.publish(post.id, post.revision),
            attempts: 5,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: { age: 86400, count: 1000 },
            removeOnFail: false,
          },
        );
    },
    { connection },
  );
  await maintenance.upsertJobScheduler(
    'reconcile-every-minute',
    { every: 60000 },
    { name: 'reconcile-scheduled-posts', data: { version: 1 } },
  );
  worker.on('failed', (job, error) =>
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'job_failed',
        jobId: job?.id,
        jobName: job?.name,
        error: error.message,
      }),
    ),
  );
  console.log(JSON.stringify({ level: 'info', event: 'worker_ready' }));
  async function shutdown() {
    await worker.close();
    await maintenanceWorker.close();
    await queue.close();
    await maintenance.close();
    await db.$disconnect();
    await connection.quit();
    process.exit(0);
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
void bootstrap();
