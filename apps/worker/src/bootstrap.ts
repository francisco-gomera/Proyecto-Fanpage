import { OutboxRelay } from './outbox-relay';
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
import type { PublishMediaJobV1, ProcessMediaJobV1 } from '@fanpage/contracts';
import { jobIds } from '@fanpage/contracts';
import { Processors } from './processors';
import { MediaProcessor } from './media-processor';
import { WorkerStorage } from './storage';

async function bootstrap() {
  parseServerEnv(process.env);
  const db = new PrismaClient();
  const connection = new IORedis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  const queue = new Queue<PublishMediaJobV1>('facebook-publishing', { connection });
  const mediaQueue = new Queue<ProcessMediaJobV1>('media-processing', { connection });
  const outboxRelay = new OutboxRelay(db, queue, mediaQueue, connection);
  await outboxRelay.start();
  const processors = new Processors(db, queue);
  const mediaProcessor = new MediaProcessor(db, new WorkerStorage());
  const mediaWorker = new Worker<ProcessMediaJobV1>(
    'media-processing',
    async (job) => {
      await mediaProcessor.process(job);
    },
    { connection, concurrency: 3 },
  );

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
      // Increment revision atomically to ensure BullMQ gets a fresh unique job ID
      // and workers automatically ignore any stale previous job
      const overdue = await db.scheduledPost.findMany({
        where: { status: { in: ['SCHEDULED', 'QUEUED'] }, scheduledFor: { lte: now } },
        select: { id: true, revision: true },
      });
      for (const post of overdue) {
        const updated = await db.scheduledPost.updateMany({
          where: { id: post.id, revision: post.revision, status: { in: ['SCHEDULED', 'QUEUED'] } },
          data: { revision: { increment: 1 } },
        });
        if (updated.count === 1) {
          const newRevision = post.revision + 1;
          const oldJob = await queue.getJob(jobIds.publish(post.id, post.revision));
          if (oldJob) await oldJob.remove().catch(() => {});
          await queue.add(
            'publish-media',
            { version: 1, postId: post.id, revision: newRevision },
            {
              jobId: jobIds.publish(post.id, newRevision),
              priority: 1,
              attempts: 3,
              backoff: { type: 'exponential', delay: 8000 },
              removeOnComplete: { age: 86400, count: 1000 },
              removeOnFail: { age: 86400, count: 1000 },
            },
          );
        }
      }

      // 2. Reconcile posts in PUBLISH_UNKNOWN via Facebook Graph API
      const unknownPosts = await db.scheduledPost.findMany({
        where: { status: 'PUBLISH_UNKNOWN' },
        select: { id: true, revision: true },
      });
      for (const post of unknownPosts) {
        await processors.reconcilePost(post.id, post.revision);
      }

      // 3. Auto-heal stuck PROCESSING_MEDIA posts (no update in last 60 seconds)
      const stuckProcessing = await db.scheduledPost.findMany({
        where: {
          status: 'PROCESSING_MEDIA',
          updatedAt: { lte: new Date(now.getTime() - 60000) },
        },
        select: { id: true, revision: true },
      });
      for (const post of stuckProcessing) {
        const oldJob = await queue.getJob(jobIds.process(post.id, post.revision));
        if (oldJob) {
          const state = await oldJob.getState();
          if (['active', 'delayed', 'waiting'].includes(state)) continue;
          await oldJob.remove().catch(() => {});
        }
        await queue.add(
          'check-media-processing',
          { version: 1, postId: post.id, revision: post.revision },
          {
            jobId: jobIds.process(post.id, post.revision),
            priority: 5,
            attempts: 15,
            backoff: { type: 'exponential', delay: 10000 },
            removeOnComplete: { age: 86400, count: 1000 },
            removeOnFail: { age: 86400, count: 1000 },
          },
        );
      }

      // 4. Auto-heal temporary network/transient failures in PUBLISH_FAILED (created within last 2 hours)
      const transientFailed = await db.scheduledPost.findMany({
        where: {
          status: 'PUBLISH_FAILED',
          updatedAt: { gte: new Date(now.getTime() - 2 * 3600 * 1000) },
          lastErrorCode: {
            in: [
              'META_NETWORK_ERROR',
              'EACCES',
              'ECONNRESET',
              'ETIMEDOUT',
              'FETCH_FAILED',
              '429',
              '500',
              '502',
              '503',
              '504',
            ],
          },
        },
        select: { id: true, revision: true },
      });
      for (const post of transientFailed) {
        const updated = await db.scheduledPost.updateMany({
          where: { id: post.id, revision: post.revision, status: 'PUBLISH_FAILED' },
          data: {
            status: 'QUEUED',
            revision: { increment: 1 },
            lastErrorMessage: 'Auto-recuperando publicación por fallo transitorio...',
          },
        });
        if (updated.count === 1) {
          const newRevision = post.revision + 1;
          const oldJob = await queue.getJob(jobIds.publish(post.id, post.revision));
          if (oldJob) await oldJob.remove().catch(() => {});
          await queue.add(
            'publish-media',
            { version: 1, postId: post.id, revision: newRevision },
            {
              jobId: jobIds.publish(post.id, newRevision),
              priority: 1,
              attempts: 3,
              backoff: { type: 'exponential', delay: 8000 },
              removeOnComplete: { age: 86400, count: 1000 },
              removeOnFail: { age: 86400, count: 1000 },
            },
          );
        }
      }

      // 5. Auto-heal stuck or failed comments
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
        const oldJob = await queue.getJob(jobIds.comment(post.id, post.revision));
        if (oldJob) {
          const state = await oldJob.getState();
          if (['active', 'delayed', 'waiting'].includes(state)) continue;
          await oldJob.remove().catch(() => {});
        }
        await queue.add(
          'publish-first-comment',
          { version: 1, postId: post.id, revision: post.revision },
          {
            jobId: jobIds.comment(post.id, post.revision),
            priority: 3,
            attempts: 3,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: { age: 86400, count: 1000 },
            removeOnFail: { age: 86400, count: 1000 },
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
    await outboxRelay.stop();
    await mediaQueue.close();
    await mediaWorker.close();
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
