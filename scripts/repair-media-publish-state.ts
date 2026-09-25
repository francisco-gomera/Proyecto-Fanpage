import '@fanpage/config';
import { PrismaClient, ensureOutboxEvent } from '@fanpage/database';
import { outboxKeys } from '@fanpage/contracts';

async function main() {
  const apply = process.argv.includes('--apply');
  const dryRun = !apply || process.argv.includes('--dry-run');

  console.log(`[RepairMediaPublishState] Starting (Mode: ${dryRun ? 'DRY-RUN' : 'APPLY'})...`);

  const db = new PrismaClient();
  try {
    const posts = await db.scheduledPost.findMany({
      where: {
        status: { in: ['SCHEDULED', 'QUEUED', 'WAITING_MEDIA', 'PUBLISH_FAILED'] },
        facebookObjectId: null,
      },
      include: {
        mediaAsset: true,
      },
    });

    let scanned = 0;
    let wouldChange = 0;
    let changed = 0;
    let skipped = 0;
    let errors = 0;

    for (const post of posts) {
      scanned++;
      const media = post.mediaAsset;
      if (!media) {
        skipped++;
        continue;
      }

      const isTerminal = ['CANCELLED', 'COMPLETED', 'PUBLISHED', 'PUBLISH_UNKNOWN'].includes(
        post.status,
      );
      if (isTerminal) {
        skipped++;
        continue;
      }

      try {
        if (media.status === 'VALIDATED') {
          // If post is in WAITING_MEDIA or has stale error code
          const needsQueuing =
            post.status === 'WAITING_MEDIA' ||
            post.lastErrorCode === 'MEDIA_PROCESSING_IN_PROGRESS';
          if (needsQueuing || post.status === 'QUEUED') {
            wouldChange++;
            if (!dryRun) {
              await db.$transaction(async (tx) => {
                await tx.scheduledPost.update({
                  where: { id: post.id },
                  data: {
                    status: 'QUEUED',
                    lastErrorCode: null,
                    lastErrorMessage: null,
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
                  scheduledFor: new Date(),
                });
              });
              changed++;
              console.log(
                `[REPAIRED] Post ${post.id} (rev ${post.revision}) -> QUEUED + POST_PUBLISH`,
              );
            } else {
              console.log(
                `[WOULD REPAIR] Post ${post.id} (rev ${post.revision}) -> QUEUED + POST_PUBLISH`,
              );
            }
          } else {
            skipped++;
          }
        } else if (media.status === 'UPLOADED' || media.status === 'PROCESSING') {
          if (post.status !== 'WAITING_MEDIA' && post.status !== 'SCHEDULED') {
            wouldChange++;
            if (!dryRun) {
              await db.scheduledPost.update({
                where: { id: post.id },
                data: {
                  status: 'WAITING_MEDIA',
                  lastErrorCode: null,
                  lastErrorMessage: null,
                },
              });
              changed++;
              console.log(`[REPAIRED] Post ${post.id} (rev ${post.revision}) -> WAITING_MEDIA`);
            } else {
              console.log(`[WOULD REPAIR] Post ${post.id} (rev ${post.revision}) -> WAITING_MEDIA`);
            }
          } else {
            skipped++;
          }
        } else if (media.status === 'FAILED') {
          if (
            post.status !== 'PUBLISH_FAILED' ||
            post.lastErrorCode !== 'MEDIA_PROCESSING_FAILED'
          ) {
            wouldChange++;
            if (!dryRun) {
              await db.scheduledPost.update({
                where: { id: post.id },
                data: {
                  status: 'PUBLISH_FAILED',
                  lastErrorCode: 'MEDIA_PROCESSING_FAILED',
                  lastErrorMessage: 'El procesamiento del archivo multimedia falló.',
                },
              });
              changed++;
              console.log(`[REPAIRED] Post ${post.id} (rev ${post.revision}) -> PUBLISH_FAILED`);
            } else {
              console.log(
                `[WOULD REPAIR] Post ${post.id} (rev ${post.revision}) -> PUBLISH_FAILED`,
              );
            }
          } else {
            skipped++;
          }
        } else {
          skipped++;
        }
      } catch (err: any) {
        errors++;
        console.error(`[ERROR] Processing post ${post.id}:`, err.message);
      }
    }

    console.log(
      `\n[Summary] Scanned: ${scanned}, Would Change: ${wouldChange}, Changed: ${changed}, Skipped: ${skipped}, Errors: ${errors}`,
    );
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
