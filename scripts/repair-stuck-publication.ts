import '@fanpage/config';
import { PrismaClient, ensureOutboxEvent } from '@fanpage/database';
import { jobIds, outboxKeys } from '@fanpage/contracts';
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
  const apply = process.argv.includes('--apply');
  const dryRun = !apply || process.argv.includes('--dry-run');
  const filterPostId = parseArg('--post-id');

  console.log(`\n======================================================`);
  console.log(`🛠️ REPARACIÓN SEGURA DE PUBLICACIONES`);
  console.log(
    `Modo: ${dryRun ? 'DRY-RUN (simulación, sin cambios)' : 'APPLY (modificaciones activadas)'}`,
  );
  if (filterPostId) console.log(`Filtro: solo post ${filterPostId}`);
  console.log(`======================================================\n`);

  const db = new PrismaClient();
  const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  const url = new URL(redisUrl);
  const connection = new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
    ...(url.protocol === 'rediss:' ? { tls: { servername: url.hostname } } : {}),
  });
  const publishQueue = new Queue('publishing', { connection });
  const mediaQueue = new Queue('media-processing', { connection });

  try {
    const whereClause: any = filterPostId
      ? { id: filterPostId }
      : {
          status: {
            in: ['WAITING_MEDIA', 'QUEUED', 'PUBLISHING', 'PROCESSING_MEDIA', 'PUBLISH_UNKNOWN'],
          },
        };

    const posts = await db.scheduledPost.findMany({
      where: whereClause,
      include: {
        mediaAsset: true,
      },
    });

    console.log(`Posts candidatos encontrados: ${posts.length}\n`);

    let scanned = 0;
    let actionsTaken = 0;
    let skipped = 0;

    for (const post of posts) {
      scanned++;
      const now = new Date();
      const media = post.mediaAsset;

      console.log(
        `[#${scanned}] Evaluando Post ${post.id} (Estado: ${post.status}, Revision: ${post.revision}, Media: ${media ? `${media.id} [${media.status}]` : 'Ninguno'})`,
      );

      // 1. WAITING_MEDIA + VALIDATED
      if (post.status === 'WAITING_MEDIA' && media?.status === 'VALIDATED') {
        console.log(
          `  -> CASO 1: Post WAITING_MEDIA pero Media ya VALIDATED. Liberando post a QUEUED...`,
        );
        actionsTaken++;
        if (!dryRun) {
          await db.$transaction(async (tx) => {
            await tx.scheduledPost.update({
              where: { id: post.id },
              data: {
                status: 'QUEUED',
                lastErrorCode: null,
                lastErrorMessage: null,
                lastProgressAt: now,
              },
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
          console.log(`  ✅ [APPLY] Post ${post.id} puesto en QUEUED y encolado POST_PUBLISH`);
        } else {
          console.log(
            `  🔍 [DRY-RUN] Se pondría el post ${post.id} en QUEUED y se encolaría POST_PUBLISH`,
          );
        }
        continue;
      }

      // 2. WAITING_MEDIA + UPLOADED (o Media atascado en UPLOADED)
      if (post.status === 'WAITING_MEDIA' && media?.status === 'UPLOADED') {
        const jobId = jobIds.processMedia(media.id, media.processingGeneration);
        const job = await mediaQueue.getJob(jobId);
        const state = job ? await job.getState() : 'missing';

        if (state === 'missing' || state === 'completed' || state === 'failed') {
          console.log(
            `  -> CASO 2: Media ${media.id} en UPLOADED pero job BullMQ está ${state}. Incrementando generación a ${media.processingGeneration + 1}...`,
          );
          actionsTaken++;
          if (!dryRun) {
            await db.$transaction(async (tx) => {
              const updated = await tx.mediaAsset.update({
                where: { id: media.id },
                data: {
                  processingGeneration: { increment: 1 },
                  processingStatus: 'QUEUED',
                  processingQueuedAt: now,
                  processingLeaseId: null,
                  processingLeaseUntil: null,
                },
              });
              await ensureOutboxEvent(tx, {
                dedupeKey: outboxKeys.mediaProcess(media.id, updated.processingGeneration),
                eventType: 'MEDIA_PROCESS',
                aggregateType: 'MediaAsset',
                aggregateId: media.id,
                payload: {
                  mediaAssetId: media.id,
                  workspaceId: media.workspaceId,
                  generation: updated.processingGeneration,
                },
                scheduledFor: now,
              });
            });
            console.log(
              `  ✅ [APPLY] Media ${media.id} incrementado a gen ${media.processingGeneration + 1} y encolado MEDIA_PROCESS`,
            );
          } else {
            console.log(
              `  🔍 [DRY-RUN] Se incrementaría generación a ${media.processingGeneration + 1} y se crearía outbox MEDIA_PROCESS`,
            );
          }
          continue;
        } else {
          console.log(`  ℹ️ Media job está actualmente activo/esperando (${state}). No se toca.`);
          skipped++;
          continue;
        }
      }

      // 3. PROCESSING + lease expirado
      if (
        media?.status === 'PROCESSING' &&
        media.processingLeaseUntil &&
        media.processingLeaseUntil < now
      ) {
        console.log(
          `  -> CASO 3: Media ${media.id} con lease expirado (${media.processingLeaseUntil.toISOString()}). Recuperando a UPLOADED con nueva generación...`,
        );
        actionsTaken++;
        if (!dryRun) {
          await db.$transaction(async (tx) => {
            const updated = await tx.mediaAsset.update({
              where: { id: media.id },
              data: {
                status: 'UPLOADED',
                processingStatus: 'QUEUED',
                processingGeneration: { increment: 1 },
                processingQueuedAt: now,
                processingLeaseId: null,
                processingLeaseUntil: null,
              },
            });
            await ensureOutboxEvent(tx, {
              dedupeKey: outboxKeys.mediaProcess(media.id, updated.processingGeneration),
              eventType: 'MEDIA_PROCESS',
              aggregateType: 'MediaAsset',
              aggregateId: media.id,
              payload: {
                mediaAssetId: media.id,
                workspaceId: media.workspaceId,
                generation: updated.processingGeneration,
              },
              scheduledFor: now,
            });
          });
          console.log(
            `  ✅ [APPLY] Media ${media.id} restaurado a UPLOADED gen ${media.processingGeneration + 1}`,
          );
        } else {
          console.log(
            `  🔍 [DRY-RUN] Se restauraría a UPLOADED con gen ${media.processingGeneration + 1}`,
          );
        }
        continue;
      }

      // 4. QUEUED + job ausente (o sin facebookObjectId)
      if (post.status === 'QUEUED') {
        const publishJobId = jobIds.publish(post.id, post.revision);
        const publishJob = await publishQueue.getJob(publishJobId);
        const state = publishJob ? await publishJob.getState() : 'missing';

        if (state === 'missing' || state === 'completed' || state === 'failed') {
          console.log(
            `  -> CASO 4: Post en QUEUED pero job publish está ${state}. Re-encolando POST_PUBLISH...`,
          );
          actionsTaken++;
          if (!dryRun) {
            await db.$transaction(async (tx) => {
              await tx.scheduledPost.update({
                where: { id: post.id },
                data: { lastProgressAt: now },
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
            console.log(`  ✅ [APPLY] POST_PUBLISH re-encolado para post ${post.id}`);
          } else {
            console.log(`  🔍 [DRY-RUN] Se re-encolaría POST_PUBLISH para post ${post.id}`);
          }
          continue;
        }
      }

      // 5. PUBLISHING > 2 min sin facebookObjectId -> PUBLISH_UNKNOWN + reconciliar
      const publishingAgeMs = post.publishingStartedAt
        ? now.getTime() - post.publishingStartedAt.getTime()
        : 0;
      if (post.status === 'PUBLISHING' && publishingAgeMs > 120_000) {
        console.log(
          `  -> CASO 5: Post en PUBLISHING por más de 2 min (${Math.round(publishingAgeMs / 1000)}s). Moviendo a PUBLISH_UNKNOWN para reconciliar sin re-postear ciegamente...`,
        );
        actionsTaken++;
        if (!dryRun) {
          await db.scheduledPost.update({
            where: { id: post.id },
            data: {
              status: 'PUBLISH_UNKNOWN',
              lastErrorCode: 'PUBLISH_STALLED',
              lastErrorMessage:
                'La publicación superó el tiempo máximo de espera. Verificando estado en Facebook...',
              lastProgressAt: now,
            },
          });
          console.log(`  ✅ [APPLY] Post ${post.id} movido a PUBLISH_UNKNOWN`);
        } else {
          console.log(`  🔍 [DRY-RUN] Se movería post ${post.id} a PUBLISH_UNKNOWN`);
        }
        continue;
      }

      // 6. PROCESSING_MEDIA -> GET Meta status check
      if (post.status === 'PROCESSING_MEDIA') {
        if (!post.facebookObjectId) {
          console.log(
            `  ⚠️ Post en PROCESSING_MEDIA pero sin facebookObjectId. Requiere revisión manual.`,
          );
          skipped++;
          continue;
        }
        const nextRound = (post.metaCheckRound ?? 0) + 1;
        console.log(
          `  -> CASO 6: Post en PROCESSING_MEDIA con facebookObjectId=${post.facebookObjectId}. Encolando POST_MEDIA_CHECK (round ${nextRound})...`,
        );
        actionsTaken++;
        if (!dryRun) {
          await db.$transaction(async (tx) => {
            await tx.scheduledPost.update({
              where: { id: post.id },
              data: { lastProgressAt: now },
            });
            await ensureOutboxEvent(tx, {
              dedupeKey: outboxKeys.metaCheck(post.id, post.revision, nextRound),
              eventType: 'POST_MEDIA_CHECK',
              aggregateType: 'ScheduledPost',
              aggregateId: post.id,
              payload: {
                postId: post.id,
                revision: post.revision,
                round: nextRound,
              },
              scheduledFor: now,
            });
          });
          console.log(
            `  ✅ [APPLY] POST_MEDIA_CHECK round ${nextRound} encolado para post ${post.id}`,
          );
        } else {
          console.log(
            `  🔍 [DRY-RUN] Se encolaría POST_MEDIA_CHECK round ${nextRound} para post ${post.id}`,
          );
        }
        continue;
      }

      console.log(`  ℹ️ Ninguna acción requerida.`);
      skipped++;
    }

    console.log(`\n======================================================`);
    console.log(
      `[Resumen] Escaneados: ${scanned}, Acciones: ${actionsTaken}, Ignorados: ${skipped}`,
    );
    console.log(`======================================================\n`);
  } catch (err: any) {
    console.error('Error durante ejecución de reparación:', err);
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
