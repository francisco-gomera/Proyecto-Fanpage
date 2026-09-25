import http from 'node:http';
import { StructuredLogger, runWithTraceContext } from '@fanpage/logger';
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
import { PrismaClient, ensureOutboxEvent, rearmOutboxEvent } from '@fanpage/database';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import type { PublishMediaJobV1, ProcessMediaJobV1 } from '@fanpage/contracts';
import { jobIds, outboxKeys } from '@fanpage/contracts';
import { Processors } from './processors';
import { MediaProcessor } from './media-processor';
import { WorkerStorage } from './storage';

async function bootstrap() {
  parseServerEnv(process.env);
  const workerLogger = new StructuredLogger({ context: 'Worker' });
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
      return runWithTraceContext(
        { jobId: job.id, jobName: job.name, mediaAssetId: job.data.mediaAssetId },
        async () => {
          workerLogger.info(`Starting media processing job ${job.name}`, {
            jobId: job.id,
            mediaAssetId: job.data.mediaAssetId,
          });
          await mediaProcessor.process(job);
          workerLogger.info(`Completed media processing job ${job.name}`, {
            jobId: job.id,
            mediaAssetId: job.data.mediaAssetId,
          });
        },
      );
    },
    {
      connection,
      concurrency: Number(process.env.MEDIA_WORKER_CONCURRENCY ?? 1),
      lockDuration: Number(process.env.MEDIA_JOB_LOCK_DURATION_MS ?? 300000),
      maxStalledCount: Number(process.env.MEDIA_JOB_MAX_STALLED_COUNT ?? 2),
    },
  );

  const worker = new Worker<PublishMediaJobV1>(
    'facebook-publishing',
    async (job) => {
      return runWithTraceContext(
        {
          jobId: job.id,
          jobName: job.name,
          postId: job.data.postId,
          revision: job.data.revision,
        },
        async () => {
          workerLogger.info(`Starting publishing job ${job.name}`, {
            jobId: job.id,
            postId: job.data.postId,
            revision: job.data.revision,
          });
          let result;
          if (job.name === 'publish-media') result = await processors.publish(job);
          else if (job.name === 'check-media-processing') result = await processors.checkVideo(job);
          else if (job.name === 'publish-first-comment') result = await processors.comment(job);
          else throw new Error(`Unknown job ${job.name}`);
          workerLogger.info(`Completed publishing job ${job.name}`, {
            jobId: job.id,
            postId: job.data.postId,
          });
          return result;
        },
      );
    },
    {
      connection,
      concurrency: Number(process.env.PUBLISH_WORKER_CONCURRENCY ?? 5),
    },
  );
  const maintenanceIntervalMs = Number(process.env.MAINTENANCE_INTERVAL_MS ?? 300000);
  const maintenance = new Queue('maintenance', { connection });
  const maintenanceWorker = new Worker(
    'maintenance',
    async (job) => {
      if (job.name !== 'reconcile-scheduled-posts') return;
      const now = new Date();

      // 1. Repair overdue SCHEDULED or QUEUED posts without blindly incrementing revision
      const overdue = await db.scheduledPost.findMany({
        where: {
          status: { in: ['SCHEDULED', 'QUEUED'] },
          scheduledFor: { lte: now },
          facebookObjectId: null,
        },
        include: { mediaAsset: true },
      });

      for (const post of overdue) {
        if (!post.mediaAsset || post.mediaAsset.status === 'VALIDATED') {
          // Media is ready: atomically set QUEUED and ensure outbox event exists for current revision
          await db.$transaction(async (tx) => {
            await tx.scheduledPost.updateMany({
              where: {
                id: post.id,
                revision: post.revision,
                status: 'SCHEDULED',
                facebookObjectId: null,
              },
              data: { status: 'QUEUED' },
            });

            await ensureOutboxEvent(tx, {
              dedupeKey: outboxKeys.publish(post.id, post.revision),
              eventType: 'POST_PUBLISH',
              aggregateType: 'ScheduledPost',
              aggregateId: post.id,
              payload: {
                postId: post.id,
                revision: post.revision,
                scheduledFor: null,
              },
              scheduledFor: now,
            });
          });
        } else if (
          post.mediaAsset.status === 'UPLOADED' ||
          post.mediaAsset.status === 'PROCESSING'
        ) {
          // Media is still preparing: move to WAITING_MEDIA without bumping revision or creating Redis jobs
          await db.scheduledPost.updateMany({
            where: {
              id: post.id,
              revision: post.revision,
              status: { in: ['SCHEDULED', 'QUEUED'] },
              facebookObjectId: null,
            },
            data: { status: 'WAITING_MEDIA' },
          });
        } else if (post.mediaAsset.status === 'FAILED') {
          // Media failed: mark PUBLISH_FAILED without retry
          await db.scheduledPost.updateMany({
            where: {
              id: post.id,
              revision: post.revision,
              status: { in: ['SCHEDULED', 'QUEUED', 'WAITING_MEDIA'] },
              facebookObjectId: null,
            },
            data: {
              status: 'PUBLISH_FAILED',
              lastErrorCode: 'MEDIA_PROCESSING_FAILED',
              lastErrorMessage: 'El procesamiento del archivo multimedia falló.',
            },
          });
        }
      }

      // 2. Recover failed outbox events for posts that are still in QUEUED or SCHEDULED
      await db.$executeRaw`
        UPDATE "OutboxEvent" o
        SET "status" = 'PENDING',
            "attempts" = 0,
            "lastError" = NULL,
            "scheduledFor" = NOW()
        FROM "ScheduledPost" p
        WHERE o."aggregateId" = p."id"
          AND o."eventType" = 'POST_PUBLISH'
          AND o."status" = 'FAILED'
          AND p."status" IN ('QUEUED', 'SCHEDULED')
          AND p."facebookObjectId" IS NULL
      `;

      // 3. Reconcile posts in PUBLISH_UNKNOWN via Facebook Graph API
      const unknownPosts = await db.scheduledPost.findMany({
        where: { status: 'PUBLISH_UNKNOWN' },
        select: { id: true, revision: true },
      });
      for (const post of unknownPosts) {
        await processors.reconcilePost(post.id, post.revision);
      }

      // 4. Auto-heal stuck PROCESSING_MEDIA posts (no update in last 60 seconds)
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

      // 5. Auto-heal temporary network/transient failures in PUBLISH_FAILED (created within last 2 hours)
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
        include: { mediaAsset: true },
      });
      for (const post of transientFailed) {
        if (!post.mediaAsset || post.mediaAsset.status === 'VALIDATED') {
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
            await ensureOutboxEvent(db, {
              dedupeKey: outboxKeys.publish(post.id, newRevision),
              eventType: 'POST_PUBLISH',
              aggregateType: 'ScheduledPost',
              aggregateId: post.id,
              payload: {
                postId: post.id,
                revision: newRevision,
                scheduledFor: null,
              },
              scheduledFor: now,
            });
          }
        }
      }

      // 7. Recover expired MediaAsset processing leases (Phase 2 & 3)
      const expiredMedia = await db.mediaAsset.findMany({
        where: {
          status: 'PROCESSING',
          processingLeaseUntil: { lt: now },
        },
        select: {
          id: true,
          workspaceId: true,
          processingLeaseId: true,
        },
      });

      for (const media of expiredMedia) {
        workerLogger.warn('media_lease_expired', {
          mediaAssetId: media.id,
          leaseId: media.processingLeaseId,
        });

        await db.$transaction(async (tx) => {
          const recovered = await tx.mediaAsset.updateMany({
            where: {
              id: media.id,
              status: 'PROCESSING',
              processingLeaseUntil: { lt: now },
            },
            data: {
              status: 'UPLOADED',
              processingStatus: 'QUEUED',
              processingLeaseId: null,
              processingLeaseUntil: null,
              processingError: 'Processing lease expired; automatically recovered.',
            },
          });

          if (recovered.count !== 1) return;

          const dedupeKey = outboxKeys.mediaProcess(media.id);
          const rearmed = await rearmOutboxEvent(tx, { dedupeKey, scheduledFor: now });
          if (rearmed > 0) {
            workerLogger.info('outbox_rearmed', {
              dedupeKey,
              mediaAssetId: media.id,
              count: rearmed,
            });
          } else {
            await ensureOutboxEvent(tx, {
              dedupeKey,
              eventType: 'MEDIA_PROCESS',
              aggregateType: 'MediaAsset',
              aggregateId: media.id,
              payload: {
                mediaAssetId: media.id,
                workspaceId: media.workspaceId,
              },
              scheduledFor: now,
            });
          }
        });
        workerLogger.info('media_lease_recovered', { mediaAssetId: media.id });
      }

      // 6. Auto-heal stuck or failed comments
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
    'reconcile-periodic',
    { every: maintenanceIntervalMs },
    { name: 'reconcile-scheduled-posts', data: { version: 1 } },
  );
  worker.on('failed', (job, error) => {
    workerLogger.error(`Publishing job failed: ${job?.name}`, error, {
      jobId: job?.id,
      jobName: job?.name,
    });
  });

  mediaWorker.on('stalled', (jobId) => {
    workerLogger.error('Media job stalled', undefined, { jobId });
  });
  mediaWorker.on('error', (error) => {
    workerLogger.error('Media Worker internal error', error);
  });
  connection.on('error', (error) => {
    workerLogger.error('Redis connection error', error);
  });
  connection.on('reconnecting', () => {
    workerLogger.warn('Redis connection reconnecting');
  });
  mediaWorker.on('failed', (job, error) => {
    workerLogger.error(`Media processing job failed: ${job?.name}`, error, {
      jobId: job?.id,
      jobName: job?.name,
    });
  });
  const port = process.env.PORT || 10000;
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: 'fanpage-worker' }));
  });
  server.listen(port, () => {
    workerLogger.info(`Worker health server listening on port ${port}`);
  });
  workerLogger.info('Worker processes initialized and ready');
  async function shutdown() {
    workerLogger.info('Shutdown signal received, draining workers and closing connections...');
    server.close();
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
