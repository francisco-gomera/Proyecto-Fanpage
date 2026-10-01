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
import { parseWorkerEnv } from '@fanpage/config';
import { PrismaClient, ensureOutboxEvent, releasePostsForValidatedMedia } from '@fanpage/database';
import { Queue, Worker } from 'bullmq';
import type { PublishMediaJobV1, ProcessMediaJob } from '@fanpage/contracts';
import { jobIds, outboxKeys } from '@fanpage/contracts';
import { createRedisClient } from './redis-client';
import { Processors } from './processors';
import { MediaProcessor } from './media-processor';
import { WorkerStorage } from './storage';
import {
  recoverPublishDelivery,
  recoverCommentDelivery,
  recoverMetaCheckDelivery,
} from './queue-recovery';
import { TokenVault } from '@fanpage/security';
import { MetaAnalyticsClient } from './analytics/meta-analytics.client';
import { AnalyticsCollector } from './analytics/analytics-collector';
import { AnalyticsRunner } from './analytics/analytics-runner';

async function bootstrap() {
  parseWorkerEnv(process.env);
  const workerLogger = new StructuredLogger({ context: 'Worker' });
  const db = new PrismaClient();
  const connection = createRedisClient(process.env.REDIS_URL!, { label: 'Worker' });
  const queue = new Queue<PublishMediaJobV1>('facebook-publishing', { connection });
  const mediaQueue = new Queue<ProcessMediaJob>('media-processing', { connection });
  const outboxRelay = new OutboxRelay(db, queue, mediaQueue, connection);
  await outboxRelay.start();
  const processors = new Processors(db, queue);
  const mediaProcessor = new MediaProcessor(db, new WorkerStorage());
  const mediaWorker = new Worker<ProcessMediaJob>(
    'media-processing',
    async (job) => {
      return runWithTraceContext(
        { jobId: job.id, jobName: job.name, mediaAssetId: job.data.mediaAssetId },
        async () => {
          workerLogger.info(`Starting media processing job ${job.name}`, {
            jobId: job.id,
            mediaAssetId: job.data.mediaAssetId,
          });
          const outcome = await mediaProcessor.process(job);
          if (outcome?.status === 'VALIDATED') {
            workerLogger.info(`Completed media processing job ${job.name}`, {
              jobId: job.id,
              mediaAssetId: job.data.mediaAssetId,
            });
          } else if (outcome?.status === 'TERMINAL_FAILURE') {
            workerLogger.error(`Media processing ended in terminal failure for job ${job.name}`, {
              jobId: job.id,
              mediaAssetId: job.data.mediaAssetId,
              phase: outcome.phase,
            });
          } else {
            workerLogger.info(
              `Media processing job ${job.name} finished with status ${outcome?.status ?? 'ignored'}`,
              {
                jobId: job.id,
                mediaAssetId: job.data.mediaAssetId,
              },
            );
          }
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

      // 4. Watchdog for stuck PUBLISHING (> 2 min, facebookObjectId = null): mark PUBLISH_UNKNOWN and reconcile
      const stuckPublishing = await db.scheduledPost.findMany({
        where: {
          status: 'PUBLISHING',
          facebookObjectId: null,
          OR: [
            { publishingStartedAt: { lt: new Date(now.getTime() - 2 * 60_000) } },
            { publishingStartedAt: null, updatedAt: { lt: new Date(now.getTime() - 2 * 60_000) } },
          ],
        },
        select: { id: true, revision: true },
      });
      for (const post of stuckPublishing) {
        await db.scheduledPost.updateMany({
          where: {
            id: post.id,
            revision: post.revision,
            status: 'PUBLISHING',
            facebookObjectId: null,
          },
          data: {
            status: 'PUBLISH_UNKNOWN',
            lastErrorCode: 'PUBLISHING_TIMEOUT',
            lastErrorMessage:
              'La publicación tardó más de 2 minutos sin resolución. Se inició reconciliación.',
          },
        });
        await processors.reconcilePost(post.id, post.revision);
      }

      // 5. Watchdog for stuck QUEUED (> 2 min, facebookObjectId = null): recover publish delivery
      const stuckQueued = await db.scheduledPost.findMany({
        where: {
          status: 'QUEUED',
          facebookObjectId: null,
          OR: [
            { publishRequestedAt: { lt: new Date(now.getTime() - 2 * 60_000) } },
            { publishRequestedAt: null, updatedAt: { lt: new Date(now.getTime() - 2 * 60_000) } },
          ],
        },
        select: { id: true, revision: true },
      });
      for (const post of stuckQueued) {
        await recoverPublishDelivery(db, queue, connection, {
          postId: post.id,
          revision: post.revision,
          scheduledFor: now,
        });
      }

      // 6. Watchdog for stuck WAITING_MEDIA (> 5 min)
      const stuckWaitingMedia = await db.scheduledPost.findMany({
        where: {
          status: 'WAITING_MEDIA',
          facebookObjectId: null,
          OR: [
            { lastProgressAt: { lt: new Date(now.getTime() - 5 * 60_000) } },
            { lastProgressAt: null, updatedAt: { lt: new Date(now.getTime() - 5 * 60_000) } },
          ],
        },
        include: { mediaAsset: true },
      });
      for (const post of stuckWaitingMedia) {
        if (!post.mediaAsset || post.mediaAsset.status === 'DELETED') {
          await db.scheduledPost.updateMany({
            where: { id: post.id, revision: post.revision, status: 'WAITING_MEDIA' },
            data: {
              status: 'PUBLISH_FAILED',
              lastErrorCode: 'MEDIA_MISSING',
              lastErrorMessage: 'El archivo multimedia no existe o fue eliminado.',
            },
          });
        } else if (post.mediaAsset.status === 'VALIDATED') {
          await db.$transaction(async (tx) => {
            await releasePostsForValidatedMedia(tx, post.mediaAsset!.id, now);
          });
        } else if (post.mediaAsset.status === 'FAILED') {
          await db.scheduledPost.updateMany({
            where: { id: post.id, revision: post.revision, status: 'WAITING_MEDIA' },
            data: {
              status: 'PUBLISH_FAILED',
              lastErrorCode: 'MEDIA_PROCESSING_FAILED',
              lastErrorMessage: 'El procesamiento del archivo multimedia falló.',
            },
          });
        } else if (post.mediaAsset.status === 'UPLOADED') {
          const jobId = jobIds.processMedia(
            post.mediaAsset.id,
            post.mediaAsset.processingGeneration,
          );
          const jobObj = await mediaQueue.getJob(jobId);
          const state = jobObj ? await jobObj.getState() : 'missing';
          if (!['active', 'waiting', 'delayed', 'prioritized'].includes(state)) {
            await db.$transaction(async (tx) => {
              const updated = await tx.mediaAsset.updateMany({
                where: {
                  id: post.mediaAsset!.id,
                  status: 'UPLOADED',
                  processingGeneration: post.mediaAsset!.processingGeneration,
                },
                data: {
                  processingGeneration: { increment: 1 },
                  processingQueuedAt: now,
                },
              });
              if (updated.count === 1) {
                const nextGen = post.mediaAsset!.processingGeneration + 1;
                await ensureOutboxEvent(tx, {
                  dedupeKey: outboxKeys.mediaProcess(post.mediaAsset!.id, nextGen),
                  eventType: 'MEDIA_PROCESS',
                  aggregateType: 'MediaAsset',
                  aggregateId: post.mediaAsset!.id,
                  payload: {
                    mediaAssetId: post.mediaAsset!.id,
                    workspaceId: post.mediaAsset!.workspaceId,
                    generation: nextGen,
                  },
                  scheduledFor: now,
                });
              }
            });
          }
        }
      }

      // 7. Watchdog for stuck UPLOADED / QUEUED MediaAssets (> 2 min)
      const queuedMedia = await db.mediaAsset.findMany({
        where: {
          status: 'UPLOADED',
          processingStatus: 'QUEUED',
          OR: [
            { processingQueuedAt: { lt: new Date(now.getTime() - 2 * 60_000) } },
            { processingQueuedAt: null, updatedAt: { lt: new Date(now.getTime() - 2 * 60_000) } },
          ],
        },
        select: {
          id: true,
          workspaceId: true,
          processingGeneration: true,
        },
      });
      for (const media of queuedMedia) {
        const jobId = jobIds.processMedia(media.id, media.processingGeneration);
        const jobObj = await mediaQueue.getJob(jobId);
        const state = jobObj ? await jobObj.getState() : 'missing';
        if (!['active', 'waiting', 'delayed', 'prioritized'].includes(state)) {
          workerLogger.warn('media_queued_stuck_watchdog', {
            mediaAssetId: media.id,
            jobId,
            state,
            generation: media.processingGeneration,
          });
          await db.$transaction(async (tx) => {
            const updated = await tx.mediaAsset.updateMany({
              where: {
                id: media.id,
                status: 'UPLOADED',
                processingGeneration: media.processingGeneration,
              },
              data: {
                processingGeneration: { increment: 1 },
                processingQueuedAt: now,
              },
            });
            if (updated.count !== 1) return;

            const nextGen = media.processingGeneration + 1;
            await ensureOutboxEvent(tx, {
              dedupeKey: outboxKeys.mediaProcess(media.id, nextGen),
              eventType: 'MEDIA_PROCESS',
              aggregateType: 'MediaAsset',
              aggregateId: media.id,
              payload: {
                mediaAssetId: media.id,
                workspaceId: media.workspaceId,
                generation: nextGen,
              },
              scheduledFor: now,
            });
          });
        }
      }

      // 8. Recover expired MediaAsset processing leases with generation + 1
      const expiredMedia = await db.mediaAsset.findMany({
        where: {
          status: 'PROCESSING',
          processingLeaseUntil: { lt: now },
        },
        select: {
          id: true,
          workspaceId: true,
          processingGeneration: true,
          processingLeaseId: true,
        },
      });
      for (const media of expiredMedia) {
        workerLogger.warn('media_lease_expired', {
          mediaAssetId: media.id,
          leaseId: media.processingLeaseId,
          generation: media.processingGeneration,
        });

        await db.$transaction(async (tx) => {
          const recovered = await tx.mediaAsset.updateMany({
            where: {
              id: media.id,
              status: 'PROCESSING',
              processingGeneration: media.processingGeneration,
              processingLeaseUntil: { lt: now },
            },
            data: {
              status: 'UPLOADED',
              processingStatus: 'QUEUED',
              processingGeneration: { increment: 1 },
              processingQueuedAt: now,
              processingLeaseId: null,
              processingLeaseUntil: null,
              processingError: 'Processing lease expired; automatically recovered.',
            },
          });

          if (recovered.count !== 1) return;

          const nextGen = media.processingGeneration + 1;
          await ensureOutboxEvent(tx, {
            dedupeKey: outboxKeys.mediaProcess(media.id, nextGen),
            eventType: 'MEDIA_PROCESS',
            aggregateType: 'MediaAsset',
            aggregateId: media.id,
            payload: {
              mediaAssetId: media.id,
              workspaceId: media.workspaceId,
              generation: nextGen,
            },
            scheduledFor: now,
          });
        });
        workerLogger.info('media_lease_recovered', { mediaAssetId: media.id });
      }

      // 9. Auto-heal stuck PROCESSING_MEDIA posts (> 2 min): recover POST_MEDIA_CHECK delivery
      const stuckProcessing = await db.scheduledPost.findMany({
        where: {
          status: 'PROCESSING_MEDIA',
          facebookObjectId: { not: null },
          OR: [
            { lastProgressAt: { lt: new Date(now.getTime() - 2 * 60_000) } },
            { lastProgressAt: null, updatedAt: { lt: new Date(now.getTime() - 2 * 60_000) } },
          ],
        },
        select: { id: true, revision: true, metaCheckRound: true },
      });
      for (const post of stuckProcessing) {
        const nextRound = (post.metaCheckRound ?? 0) + 1;
        await recoverMetaCheckDelivery(db, queue, connection, {
          postId: post.id,
          revision: post.revision,
          round: nextRound,
          scheduledFor: now,
        });
      }

      // 10. Auto-heal temporary network/transient failures in PUBLISH_FAILED (keep SAME revision!)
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
              lastErrorMessage: 'Auto-recuperando publicación por fallo transitorio...',
            },
          });
          if (updated.count === 1) {
            await ensureOutboxEvent(db, {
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
          }
        }
      }

      // 11. Auto-heal stuck comments (exclude COMMENT_AMBIGUOUS_WRITE!)
      const stuckComments = await db.scheduledPost.findMany({
        where: {
          status: 'COMMENT_PENDING',
          lastErrorCode: { not: 'COMMENT_AMBIGUOUS_WRITE' },
          firstComment: { not: null },
          facebookCommentId: null,
          updatedAt: { lte: new Date(now.getTime() - 60000) },
        },
        select: { id: true, revision: true },
      });
      for (const post of stuckComments) {
        await recoverCommentDelivery(db, queue, connection, {
          postId: post.id,
          revision: post.revision,
          scheduledFor: now,
        });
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
  const analyticsRunnerEnabled = process.env.ANALYTICS_RUNNER_ENABLED !== 'false';
  let analyticsRunner: AnalyticsRunner | null = null;
  if (analyticsRunnerEnabled) {
    const metaAnalytics = new MetaAnalyticsClient();
    const tokenVault = new TokenVault();
    const analyticsCollector = new AnalyticsCollector(db, metaAnalytics, tokenVault);
    analyticsRunner = new AnalyticsRunner(db, analyticsCollector);
    analyticsRunner.start();
    workerLogger.info('AnalyticsRunner initialized and active');
  }

  workerLogger.info('Worker processes initialized and ready');
  async function shutdown() {
    workerLogger.info('Shutdown signal received, draining workers and closing connections...');
    server.close();
    if (analyticsRunner) {
      analyticsRunner.stop();
    }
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
