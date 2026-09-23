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
      const now = new Date();

      // 1. Reconcile overdue SCHEDULED or QUEUED posts
      const overdue = await db.scheduledPost.findMany({
        where: { status: { in: ['SCHEDULED', 'QUEUED'] }, scheduledFor: { lte: now } },
        select: { id: true, revision: true },
      });
      for (const post of overdue) {
        await queue.add(
          'publish-media',
          { version: 1, postId: post.id, revision: post.revision },
          {
            jobId: jobIds.publish(post.id, post.revision),
            priority: 1,
            attempts: 10,
            backoff: { type: 'exponential', delay: 8000 },
            removeOnComplete: { age: 86400, count: 1000 },
            removeOnFail: false,
          },
        );
      }

      // 2. Auto-heal stuck PROCESSING_MEDIA posts (no update in last 60 seconds)
      const stuckProcessing = await db.scheduledPost.findMany({
        where: {
          status: 'PROCESSING_MEDIA',
          updatedAt: { lte: new Date(now.getTime() - 60000) },
        },
        select: { id: true, revision: true },
      });
      for (const post of stuckProcessing) {
        await queue.add(
          'check-media-processing',
          { version: 1, postId: post.id, revision: post.revision },
          {
            jobId: jobIds.process(post.id, post.revision),
            priority: 5,
            attempts: 30,
            backoff: { type: 'exponential', delay: 10000 },
            removeOnComplete: { age: 86400, count: 1000 },
          },
        );
      }

      // 3. Auto-heal temporary network/transient failures in PUBLISH_FAILED (created within last 2 hours)
      const transientFailed = await db.scheduledPost.findMany({
        where: {
          status: 'PUBLISH_FAILED',
          updatedAt: { gte: new Date(now.getTime() - 2 * 3600 * 1000) },
          lastErrorCode: { in: ['META_NETWORK_ERROR', 'EACCES', 'ECONNRESET', 'ETIMEDOUT', 'FETCH_FAILED', '429', '500', '502', '503', '504'] },
        },
        select: { id: true, revision: true },
      });
      for (const post of transientFailed) {
        await db.scheduledPost.update({
          where: { id: post.id },
          data: { status: 'QUEUED', lastErrorMessage: 'Auto-recuperando publicación por fallo transitorio...' },
        });
        await queue.add(
          'publish-media',
          { version: 1, postId: post.id, revision: post.revision },
          {
            jobId: jobIds.publish(post.id, post.revision),
            priority: 1,
            attempts: 10,
            backoff: { type: 'exponential', delay: 8000 },
            removeOnComplete: { age: 86400, count: 1000 },
            removeOnFail: false,
          },
        );
      }

      // 4. Auto-heal stuck or failed comments
      const stuckComments = await db.scheduledPost.findMany({
        where: {
          status: { in: ['COMMENT_PENDING', 'COMMENT_FAILED'] },
          firstComment: { not: null },
          facebookCommentId: null,
          updatedAt: { lte: new Date(now.getTime() - 60000) },
        },
        select: { id: true, revision: true },
      });
      for (const post of stuckComments) {
        await queue.add(
          'publish-first-comment',
          { version: 1, postId: post.id, revision: post.revision },
          {
            jobId: jobIds.comment(post.id, post.revision),
            priority: 3,
            attempts: 10,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: { age: 86400, count: 1000 },
            removeOnFail: false,
          },
        );
      }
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
