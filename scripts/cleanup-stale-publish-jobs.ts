import '@fanpage/config';
import { PrismaClient } from '@fanpage/database';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import type { PublishMediaJobV1 } from '@fanpage/contracts';

async function main() {
  const apply = process.argv.includes('--apply');
  const dryRun = !apply || process.argv.includes('--dry-run');

  console.log(`[CleanupStalePublishJobs] Starting (Mode: ${dryRun ? 'DRY-RUN' : 'APPLY'})...`);

  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  const url = new URL(redisUrl);
  const connection = new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
    ...(url.protocol === 'rediss:' ? { tls: { servername: url.hostname } } : {}),
  });
  const db = new PrismaClient();
  const queue = new Queue<PublishMediaJobV1>('facebook-publishing', { connection });

  try {
    const jobs = await queue.getJobs(['waiting', 'delayed', 'failed', 'prioritized']);
    console.log(
      `[Inspect] Found ${jobs.length} jobs in queue across waiting, delayed, failed, prioritized.`,
    );

    const postIds = Array.from(
      new Set(
        jobs
          .filter((j) => j.name === 'publish-media')
          .map((j) => j.data?.postId)
          .filter(Boolean),
      ),
    );
    const posts = await db.scheduledPost.findMany({
      where: { id: { in: postIds } },
      include: { mediaAsset: true },
    });
    const postsById = new Map(posts.map((p) => [p.id, p]));

    let total = 0;
    let staleCount = 0;
    let removedCount = 0;
    let skippedCount = 0;

    for (const job of jobs) {
      if (job.name !== 'publish-media') {
        skippedCount++;
        continue;
      }
      total++;
      const post = postsById.get(job.data?.postId);
      const isStale =
        !post ||
        post.revision !== job.data?.revision ||
        ['CANCELLED', 'COMPLETED', 'WAITING_MEDIA'].includes(post.status) ||
        (post.mediaAsset && post.mediaAsset.status !== 'VALIDATED');

      if (isStale) {
        staleCount++;
        const reason = !post
          ? 'Post does not exist'
          : post.revision !== job.data?.revision
            ? `Revision mismatch (job: ${job.data?.revision}, post: ${post.revision})`
            : ['CANCELLED', 'COMPLETED', 'WAITING_MEDIA'].includes(post.status)
              ? `Post status is ${post.status}`
              : `Media status is ${post.mediaAsset?.status}`;

        if (!dryRun) {
          await job.remove();
          removedCount++;
          console.log(`[REMOVED] Job ${job.id} for post ${job.data?.postId} (Reason: ${reason})`);
        } else {
          console.log(
            `[WOULD REMOVE] Job ${job.id} for post ${job.data?.postId} (Reason: ${reason})`,
          );
        }
      } else {
        skippedCount++;
      }
    }

    console.log(
      `\n[Summary] Total publish-media jobs: ${total}, Stale: ${staleCount}, Removed: ${removedCount}, Active/Valid: ${skippedCount}`,
    );
  } finally {
    await queue.close();
    await connection.quit();
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
