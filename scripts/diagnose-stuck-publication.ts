import '@fanpage/config';
import { PrismaClient } from '@fanpage/database';
import { jobIds } from '@fanpage/contracts';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';

function parseArg(flag: string): string | null {
  const prefix = `${flag}=`;
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length).trim();
    }
  }
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1].trim();
  }
  return null;
}

async function main() {
  const postId = parseArg('--post-id');
  if (!postId) {
    console.error('Uso: pnpm tsx scripts/diagnose-stuck-publication.ts --post-id=<ID>');
    process.exit(1);
  }

  const db = new PrismaClient();
  const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  const url = new URL(redisUrl);
  const connection = new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
    ...(url.protocol === 'rediss:' ? { tls: { servername: url.hostname } } : {}),
  });
  const publishQueue = new Queue('publishing', { connection });
  const mediaQueue = new Queue('media-processing', { connection });

  console.log(`\n======================================================`);
  console.log(`🔍 DIAGNÓSTICO DE PUBLICACIÓN: ${postId}`);
  console.log(`======================================================\n`);

  try {
    const post = await db.scheduledPost.findUnique({
      where: { id: postId },
      include: {
        mediaAsset: true,
        facebookPage: {
          select: {
            id: true,
            name: true,
            accessStatus: true,
          },
        },
      },
    });

    if (!post) {
      console.error(`❌ Post con ID "${postId}" no encontrado en base de datos.`);
      process.exit(1);
    }

    console.log('📌 SCHEDULED POST:');
    console.log({
      id: post.id,
      publicationGroupId: post.publicationGroupId,
      status: post.status,
      revision: post.revision,
      publishRequestedAt: post.publishRequestedAt?.toISOString() ?? null,
      publishingStartedAt: post.publishingStartedAt?.toISOString() ?? null,
      metaProcessingStartedAt: post.metaProcessingStartedAt?.toISOString() ?? null,
      metaCheckRound: post.metaCheckRound,
      lastProgressAt: post.lastProgressAt?.toISOString() ?? null,
      facebookObjectId: post.facebookObjectId,
      facebookPermalink: post.facebookPermalink,
      scheduledFor: post.scheduledFor.toISOString(),
      publishedAt: post.publishedAt?.toISOString() ?? null,
      lastErrorCode: post.lastErrorCode,
      lastErrorMessage: post.lastErrorMessage,
      targetPage: post.facebookPage ? `${post.facebookPage.name} (${post.facebookPage.id})` : 'N/A',
    });

    if (post.mediaAsset) {
      console.log('\n🎬 MEDIA ASSET:');
      console.log({
        id: post.mediaAsset.id,
        type: post.mediaAsset.type,
        status: post.mediaAsset.status,
        processingStatus: post.mediaAsset.processingStatus,
        processingGeneration: post.mediaAsset.processingGeneration,
        processingQueuedAt: post.mediaAsset.processingQueuedAt?.toISOString() ?? null,
        processingStartedAt: post.mediaAsset.processingStartedAt?.toISOString() ?? null,
        processingLeaseId: post.mediaAsset.processingLeaseId,
        processingLeaseUntil: post.mediaAsset.processingLeaseUntil?.toISOString() ?? null,
        processingError: post.mediaAsset.processingError,
        rawStorageKey: post.mediaAsset.rawStorageKey,
        processedStorageKey: post.mediaAsset.processedStorageKey,
        thumbnailStorageKey: post.mediaAsset.thumbnailStorageKey,
      });

      // BullMQ Media Job
      const mediaJobId = jobIds.processMedia(
        post.mediaAsset.id,
        post.mediaAsset.processingGeneration,
      );
      const mediaJob = await mediaQueue.getJob(mediaJobId);
      console.log('\n⚡ BULLMQ MEDIA JOB:');
      if (mediaJob) {
        const state = await mediaJob.getState();
        console.log({
          jobId: mediaJob.id,
          name: mediaJob.name,
          state,
          data: mediaJob.data,
          attemptsMade: mediaJob.attemptsMade,
          failedReason: mediaJob.failedReason ?? null,
          processedOn: mediaJob.processedOn ? new Date(mediaJob.processedOn).toISOString() : null,
          finishedOn: mediaJob.finishedOn ? new Date(mediaJob.finishedOn).toISOString() : null,
        });
      } else {
        console.log(`⚠️ Job no encontrado en queue (jobId: ${mediaJobId})`);
      }
    } else {
      console.log('\n🎬 MEDIA ASSET: Ninguno (post de solo texto)');
    }

    // Outbox Events
    const outboxEvents = await db.outboxEvent.findMany({
      where: {
        OR: [
          { aggregateId: post.id },
          ...(post.mediaAssetId ? [{ aggregateId: post.mediaAssetId }] : []),
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });

    console.log(`\n📬 OUTBOX EVENTS (${outboxEvents.length}):`);
    for (const evt of outboxEvents) {
      console.log({
        id: evt.id,
        eventType: evt.eventType,
        dedupeKey: evt.dedupeKey,
        status: evt.status,
        attempts: evt.attempts,
        scheduledFor: evt.scheduledFor.toISOString(),
        processedAt: evt.processedAt?.toISOString() ?? null,
        lastError: evt.lastError,
        payload: evt.payload,
      });
    }

    // Publication Attempts
    const attempts = await db.publicationAttempt.findMany({
      where: { scheduledPostId: post.id },
      orderBy: { startedAt: 'desc' },
      take: 10,
    });

    console.log(`\n📋 PUBLICATION ATTEMPTS (${attempts.length}):`);
    for (const att of attempts) {
      console.log({
        id: att.id,
        step: att.step,
        status: att.status,
        attemptNumber: att.attemptNumber,
        errorCode: att.errorCode,
        errorMessage: att.errorMessage,
        startedAt: att.startedAt.toISOString(),
        finishedAt: att.finishedAt?.toISOString() ?? null,
        requestPayloadSummary: att.requestPayload ? 'Included (masked)' : null,
        responsePayloadSummary: att.responsePayload ? 'Included (masked)' : null,
      });
    }

    // BullMQ Publish Job
    const publishJobId = jobIds.publish(post.id, post.revision);
    const publishJob = await publishQueue.getJob(publishJobId);
    console.log('\n⚡ BULLMQ PUBLISH JOB:');
    if (publishJob) {
      const state = await publishJob.getState();
      console.log({
        jobId: publishJob.id,
        name: publishJob.name,
        state,
        attemptsMade: publishJob.attemptsMade,
        failedReason: publishJob.failedReason ?? null,
        processedOn: publishJob.processedOn ? new Date(publishJob.processedOn).toISOString() : null,
        finishedOn: publishJob.finishedOn ? new Date(publishJob.finishedOn).toISOString() : null,
      });
    } else {
      console.log(`⚠️ Job no encontrado en queue (jobId: ${publishJobId})`);
    }

    console.log(`\n======================================================\n`);
  } catch (err: any) {
    console.error('Error durante diagnóstico:', err);
  } finally {
    await publishQueue.close();
    await mediaQueue.close();
    await connection.quit();
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
