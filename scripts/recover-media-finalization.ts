import '@fanpage/config';
import { PrismaClient, releasePostsForValidatedMediaBulk } from '@fanpage/database';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';

function getS3Client() {
  return new S3Client({
    region: process.env.OBJECT_STORAGE_REGION,
    endpoint: process.env.OBJECT_STORAGE_ENDPOINT,
    forcePathStyle: process.env.OBJECT_STORAGE_FORCE_PATH_STYLE === 'true',
    credentials: {
      accessKeyId: process.env.OBJECT_STORAGE_ACCESS_KEY_ID!,
      secretAccessKey: process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY!,
    },
  });
}

async function checkS3Object(
  client: S3Client,
  key: string,
): Promise<{ exists: boolean; size?: number }> {
  try {
    const res = await client.send(
      new HeadObjectCommand({
        Bucket: process.env.OBJECT_STORAGE_BUCKET!,
        Key: key,
      }),
    );
    return { exists: true, size: res.ContentLength };
  } catch {
    return { exists: false };
  }
}

function parseArgs() {
  const args = process.argv.slice(2);
  let mediaId: string | undefined;
  let apply = false;
  let dryRun = true;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--media-id' || args[i] === '-m') {
      mediaId = args[i + 1];
      i++;
    } else if (args[i] === '--apply') {
      apply = true;
      dryRun = false;
    } else if (args[i] === '--dry-run') {
      dryRun = true;
      apply = false;
    }
  }

  return { mediaId, apply, dryRun };
}

async function main() {
  const { mediaId, apply, dryRun } = parseArgs();

  console.log('='.repeat(70));
  console.log(`[RecoverMediaFinalization] Mode: ${apply ? 'APPLY (Active)' : 'DRY-RUN (Safe)'}`);
  console.log('='.repeat(70));

  const db = new PrismaClient();
  const s3 = getS3Client();

  try {
    if (!mediaId) {
      console.log('\nNo --media-id provided. Scanning database for stuck/failed media assets...');
      const candidates = await db.mediaAsset.findMany({
        where: {
          OR: [
            { status: 'FAILED' },
            {
              posts: {
                some: {
                  status: 'PUBLISH_FAILED',
                  lastErrorCode: 'MEDIA_PROCESSING_FAILED',
                },
              },
            },
          ],
        },
        include: {
          _count: { select: { posts: true } },
        },
        take: 10,
        orderBy: { updatedAt: 'desc' },
      });

      if (candidates.length === 0) {
        console.log('No stuck or failed media assets found in database.');
      } else {
        console.log(`Found ${candidates.length} candidate media asset(s):`);
        for (const c of candidates) {
          console.log(
            `  - ID: ${c.id} | Status: ${c.status} | Posts: ${c._count.posts} | Error: ${c.processingError?.slice(0, 60) ?? 'none'}`,
          );
        }
        console.log('\nTo recover a specific asset, re-run with:');
        console.log('  pnpm tsx scripts/recover-media-finalization.ts --media-id <ID> --dry-run');
        console.log('  pnpm tsx scripts/recover-media-finalization.ts --media-id <ID> --apply');
      }
      return;
    }

    const media = await db.mediaAsset.findUnique({
      where: { id: mediaId },
      include: {
        posts: true,
      },
    });

    if (!media) {
      console.error(`[ERROR] MediaAsset not found for ID: ${mediaId}`);
      process.exitCode = 1;
      return;
    }

    const processedKey =
      media.processedStorageKey ??
      `workspaces/${media.workspaceId}/media/${media.id}/processed/video.mp4`;
    const thumbKey =
      media.thumbnailStorageKey ??
      `workspaces/${media.workspaceId}/media/${media.id}/processed/thumb.webp`;

    console.log(`\nMediaAsset Found:`);
    console.log(`  ID:                   ${media.id}`);
    console.log(`  Type:                 ${media.type}`);
    console.log(`  Current Status:       ${media.status}`);
    console.log(`  Processing Status:    ${media.processingStatus}`);
    console.log(`  Processing Error:     ${media.processingError ?? 'none'}`);
    console.log(`  Processed StorageKey: ${processedKey}`);
    console.log(`  Thumbnail StorageKey: ${thumbKey}`);

    console.log(`\nChecking R2 Object Storage...`);
    const [videoCheck, thumbCheck] = await Promise.all([
      checkS3Object(s3, processedKey),
      checkS3Object(s3, thumbKey),
    ]);

    console.log(
      `  Processed Video in R2: ${videoCheck.exists ? `EXISTS (${videoCheck.size} bytes)` : 'NOT FOUND'}`,
    );
    console.log(
      `  Thumbnail in R2:       ${thumbCheck.exists ? `EXISTS (${thumbCheck.size} bytes)` : 'NOT FOUND'}`,
    );

    if (!videoCheck.exists) {
      console.error(
        `\n[ABORT] Processed video does not exist in R2 (${processedKey}). Cannot recover without processed media.`,
      );
      process.exitCode = 1;
      return;
    }

    const posts = media.posts;
    const statusCounts: Record<string, number> = {};
    for (const p of posts) {
      statusCounts[p.status] = (statusCounts[p.status] ?? 0) + 1;
    }

    const recoverablePosts = posts.filter(
      (p) =>
        p.facebookObjectId === null &&
        (p.status === 'PUBLISH_FAILED' || p.status === 'WAITING_MEDIA') &&
        (p.lastErrorCode === 'MEDIA_PROCESSING_FAILED' || p.lastErrorCode === null),
    );

    const alreadyPublished = posts.filter(
      (p) => p.status === 'PUBLISHED' || p.facebookObjectId !== null,
    );

    console.log(`\nAssociated ScheduledPost(s) Summary (Total: ${posts.length}):`);
    for (const [st, count] of Object.entries(statusCounts)) {
      console.log(`  - ${st}: ${count}`);
    }
    console.log(`  Recoverable Posts:  ${recoverablePosts.length}`);
    console.log(`  Already Published:  ${alreadyPublished.length} (will be preserved unmodified)`);

    if (recoverablePosts.length === 0 && media.status === 'VALIDATED') {
      console.log('\n[INFO] Media is already VALIDATED and no posts require recovery.');
      return;
    }

    if (dryRun) {
      console.log('\n' + '='.repeat(70));
      console.log('[DRY-RUN] Actions that WOULD be executed:');
      console.log(`  1. Update MediaAsset ${media.id}:`);
      console.log(`     - status:           'VALIDATED'`);
      console.log(`     - processingStatus: 'COMPLETED'`);
      console.log(`     - storageKey:       '${processedKey}'`);
      console.log(`     - processingError:  null`);
      console.log(`  2. Reset ${recoverablePosts.length} post(s) to 'WAITING_MEDIA'`);
      console.log(
        `  3. Bulk release posts: partition into QUEUED (due now) and SCHEDULED (future)`,
      );
      console.log(`  4. Bulk create/rearm OutboxEvents for all released posts`);
      console.log('='.repeat(70));
      console.log('\nTo execute this repair, run:');
      console.log(
        `  pnpm tsx scripts/recover-media-finalization.ts --media-id ${media.id} --apply\n`,
      );
      return;
    }

    // APPLY Mode: Execute inside single interactive Prisma transaction
    console.log('\n[APPLY] Executing atomic recovery transaction...');
    const result = await db.$transaction(
      async (tx) => {
        // 1. Mark MediaAsset VALIDATED
        await tx.mediaAsset.update({
          where: { id: media.id },
          data: {
            status: 'VALIDATED',
            processingStatus: 'COMPLETED',
            storageKey: processedKey,
            processedStorageKey: processedKey,
            thumbnailStorageKey: thumbKey,
            processingError: null,
            processingLeaseId: null,
            processingLeaseUntil: null,
          },
        });

        // 2. Reset recoverable PUBLISH_FAILED posts to WAITING_MEDIA
        const resetResult = await tx.scheduledPost.updateMany({
          where: {
            mediaAssetId: media.id,
            status: 'PUBLISH_FAILED',
            lastErrorCode: 'MEDIA_PROCESSING_FAILED',
            facebookObjectId: null,
          },
          data: {
            status: 'WAITING_MEDIA',
            lastErrorCode: null,
            lastErrorMessage: null,
          },
        });

        // 3. Bulk release posts and create/rearm outbox events
        const releaseResult = await releasePostsForValidatedMediaBulk(tx, media.id);

        return {
          resetCount: resetResult.count,
          releaseResult,
        };
      },
      {
        maxWait: 5000,
        timeout: 30000,
      },
    );

    console.log('\n' + '='.repeat(70));
    console.log('[SUCCESS] MediaAsset and associated posts recovered successfully!');
    console.log(`  - MediaAsset:                  ${media.id} -> VALIDATED`);
    console.log(`  - Posts Reset from Failure:    ${result.resetCount}`);
    console.log(`  - Posts Released Total:        ${result.releaseResult.releasedCount}`);
    console.log(`  - Posts Queued (Due Now):      ${result.releaseResult.queuedCount}`);
    console.log(`  - Posts Scheduled (Future):    ${result.releaseResult.scheduledCount}`);
    console.log(
      `  - Outbox Events Created/Rearmed: ${result.releaseResult.outboxCreatedOrRearmedCount}`,
    );
    console.log('='.repeat(70) + '\n');
  } finally {
    await db.$disconnect();
    s3.destroy();
  }
}

main().catch((err) => {
  console.error('[FATAL] Unhandled recovery error:', err);
  process.exit(1);
});
