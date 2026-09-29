import { logger } from '@fanpage/logger';
import type { PrismaClient } from '@fanpage/database';
import { Queue } from 'bullmq';
import type IORedis from 'ioredis';
import {
  jobIds,
  type ProcessMediaJob,
  type PublishMediaJobV1,
  type PostPublishPayload,
  type PostCommentPayload,
  type PostCancelPayload,
  type MediaProcessPayload,
  type PostMediaCheckPayload,
} from '@fanpage/contracts';

const log = logger.child({ context: 'OutboxRelay' });

export class OutboxRelay {
  private isRunning = false;
  private timer: NodeJS.Timeout | null = null;
  private subRedis: IORedis | null = null;

  constructor(
    private db: PrismaClient,
    private publishingQueue: Queue<PublishMediaJobV1>,
    private mediaQueue: Queue<ProcessMediaJob>,
    private redis: IORedis,
  ) {}

  async start() {
    this.isRunning = true;

    try {
      this.subRedis = this.redis.duplicate();
      this.subRedis.on('error', (err) => {
        log.warn('OutboxRelay subscriber Redis error', { error: err.message });
      });
      await this.subRedis.subscribe('outbox:notify');
      this.subRedis.on('message', async () => {
        for (let round = 0; round < 10; round++) {
          const processed = await this.processBatch();
          if (processed < 25) break;
        }
      });
    } catch (err: any) {
      log.warn('Redis subscription failed, relying on poll loop', { error: err.message });
    }

    const pollIntervalMs = Number(process.env.OUTBOX_POLL_INTERVAL_MS ?? 5000);
    const loop = async () => {
      if (!this.isRunning) return;
      try {
        await this.processBatch();
      } catch (err: any) {
        log.error('Error in poll loop', err);
      }
      if (this.isRunning) {
        this.timer = setTimeout(loop, pollIntervalMs);
      }
    };
    void loop();
    log.info('Outbox relay started', { pollIntervalMs });
  }

  async stop() {
    this.isRunning = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.subRedis) {
      await this.subRedis.unsubscribe('outbox:notify').catch(() => {});
      await this.subRedis.quit().catch(() => {});
      this.subRedis = null;
    }
  }

  async claimBatch(limit = 25) {
    return this.db.$transaction(async (tx) => {
      // 1. Recover stale processing events (> 2 min old)
      await tx.$executeRaw`
        UPDATE "OutboxEvent"
        SET "status" = 'PENDING'
        WHERE "status" = 'PROCESSING'
          AND "updatedAt" < NOW() - INTERVAL '2 minutes'
      `;

      // 2. Select pending events that are due with row lock
      const events = await tx.$queryRaw<
        Array<{
          id: string;
          eventType: string;
          aggregateType: string;
          aggregateId: string;
          payload: any;
          attempts: number;
          maxAttempts: number;
          scheduledFor: Date;
        }>
      >`
        SELECT "id", "eventType", "aggregateType", "aggregateId", "payload", "attempts", "maxAttempts", "scheduledFor"
        FROM "OutboxEvent"
        WHERE "status" = 'PENDING'
          AND "scheduledFor" <= NOW()
        ORDER BY "scheduledFor" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      `;

      if (events.length === 0) return [];

      const ids = events.map((e) => e.id);
      await tx.outboxEvent.updateMany({
        where: { id: { in: ids } },
        data: { status: 'PROCESSING' },
      });

      return events;
    });
  }

  async processBatch(): Promise<number> {
    const events = await this.claimBatch(25);
    if (events.length === 0) return 0;

    for (const event of events) {
      try {
        await this.dispatchEvent(event);
        await this.db.outboxEvent.update({
          where: { id: event.id },
          data: {
            status: 'PUBLISHED',
            processedAt: new Date(),
          },
        });
      } catch (err: any) {
        const nextAttempts = event.attempts + 1;
        const isFailed = nextAttempts >= event.maxAttempts;
        const backoffMs = Math.min(60000, Math.pow(2, nextAttempts) * 1000);
        await this.db.outboxEvent.update({
          where: { id: event.id },
          data: {
            status: isFailed ? 'FAILED' : 'PENDING',
            attempts: nextAttempts,
            lastError: err.message || String(err),
            scheduledFor: new Date(Date.now() + backoffMs),
          },
        });
      }
    }

    return events.length;
  }

  async dispatchEvent(event: {
    id: string;
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    payload: any;
  }) {
    switch (event.eventType) {
      case 'POST_PUBLISH': {
        const payload = event.payload as PostPublishPayload;
        const scheduledFor = payload.scheduledFor ? new Date(payload.scheduledFor) : null;
        const delay = Math.max(0, (scheduledFor?.getTime() ?? Date.now()) - Date.now());
        await this.publishingQueue.add(
          'publish-media',
          { version: 1, postId: payload.postId, revision: payload.revision },
          {
            jobId: jobIds.publish(payload.postId, payload.revision),
            delay,
            priority: 1,
            attempts: 3,
            backoff: { type: 'exponential', delay: 8000 },
            removeOnComplete: { age: 86400, count: 1000 },
            removeOnFail: { age: 86400, count: 1000 },
          },
        );
        break;
      }

      case 'POST_COMMENT': {
        const payload = event.payload as PostCommentPayload;
        await this.publishingQueue.add(
          'publish-first-comment',
          { version: 1, postId: payload.postId, revision: payload.revision },
          {
            jobId: jobIds.comment(payload.postId, payload.revision),
            priority: 3,
            attempts: 3,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: { age: 86400, count: 1000 },
            removeOnFail: { age: 86400, count: 1000 },
          },
        );
        break;
      }

      case 'POST_CANCEL': {
        const payload = event.payload as PostCancelPayload;
        const job = await this.publishingQueue.getJob(
          jobIds.publish(payload.postId, payload.revision),
        );
        if (job) await job.remove().catch(() => {});
        break;
      }

      case 'MEDIA_PROCESS': {
        const payload = event.payload as MediaProcessPayload;
        const generation = payload.generation;
        if (generation !== undefined) {
          await this.mediaQueue.add(
            'process-media',
            {
              version: 2,
              mediaAssetId: payload.mediaAssetId,
              workspaceId: payload.workspaceId,
              generation,
            },
            {
              jobId: jobIds.processMedia(payload.mediaAssetId, generation),
              priority: 2,
              attempts: 3,
              backoff: { type: 'exponential', delay: 10000 },
              removeOnComplete: { age: 86400, count: 1000 },
              removeOnFail: { age: 86400, count: 1000 },
            },
          );
        } else {
          await this.mediaQueue.add(
            'process-media',
            { version: 1, mediaAssetId: payload.mediaAssetId, workspaceId: payload.workspaceId },
            {
              jobId: jobIds.processMedia(payload.mediaAssetId),
              priority: 2,
              attempts: 3,
              backoff: { type: 'exponential', delay: 10000 },
              removeOnComplete: { age: 86400, count: 1000 },
              removeOnFail: { age: 86400, count: 1000 },
            },
          );
        }
        break;
      }

      case 'POST_MEDIA_CHECK': {
        const payload = event.payload as PostMediaCheckPayload;
        await this.publishingQueue.add(
          'check-media-processing',
          {
            version: 1,
            postId: payload.postId,
            revision: payload.revision,
            round: payload.round,
          } as any,
          {
            jobId: jobIds.metaCheck(payload.postId, payload.revision, payload.round),
            priority: 5,
            attempts: 3,
            backoff: { type: 'fixed', delay: 5000 },
            removeOnComplete: { age: 86400, count: 1000 },
            removeOnFail: { age: 86400, count: 1000 },
          },
        );
        break;
      }

      default:
        log.warn(`Unknown event type: ${event.eventType}`, { eventId: event.id });
    }
  }
}
