import '@fanpage/config';
import { PrismaClient } from '@fanpage/database';
import { normalizeFacebookPermalink } from '@fanpage/contracts';
import { TokenVault } from '@fanpage/security';

async function main() {
  const apply = process.argv.includes('--apply');
  const dryRun = !apply || process.argv.includes('--dry-run');

  console.log(`[RepairFacebookPermalinks] Starting (Mode: ${dryRun ? 'DRY-RUN' : 'APPLY'})...`);

  const db = new PrismaClient();
  const vault = new TokenVault();

  try {
    const posts = await db.scheduledPost.findMany({
      where: {
        facebookObjectId: { not: null },
        status: { in: ['PUBLISHED', 'COMPLETED', 'COMMENT_FAILED'] },
      },
      include: {
        facebookPage: true,
      },
    });

    console.log(
      `[Inspect] Evaluated ${posts.length} published/completed posts with Facebook objects.`,
    );

    const candidates = posts.filter((p) => {
      const normalized = normalizeFacebookPermalink(p.facebookPermalink);
      return !normalized || normalized !== p.facebookPermalink;
    });

    console.log(`[Inspect] Found ${candidates.length} posts with missing or invalid permalinks.`);

    let repaired = 0;
    let failed = 0;

    for (const post of candidates) {
      const targetObjectId = post.facebookPostId ?? post.facebookObjectId!;
      console.log(`\nPost ID: ${post.id}`);
      console.log(`  Current permalink: ${post.facebookPermalink ?? '(null)'}`);
      console.log(`  Target object ID:  ${targetObjectId}`);
      console.log(
        `  Page:              ${post.facebookPage.name} (${post.facebookPage.facebookPageId})`,
      );

      if (dryRun) {
        console.log(
          `  [DRY-RUN] Would fetch Graph API permalink_url for ${targetObjectId} and update DB.`,
        );
        repaired++;
        continue;
      }

      try {
        const token = vault.decrypt({
          ciphertext: post.facebookPage.pageTokenCiphertext,
          iv: post.facebookPage.pageTokenIv,
          authTag: post.facebookPage.pageTokenAuthTag,
          keyVersion: post.facebookPage.encryptionKeyVersion,
        });

        const graphVersion = process.env.META_GRAPH_API_VERSION || 'v26.0';
        const url = `https://graph.facebook.com/${graphVersion}/${targetObjectId}?fields=permalink_url&access_token=${encodeURIComponent(token)}`;

        const res = await fetch(url);
        const data = (await res.json()) as { permalink_url?: string; error?: { message: string } };

        if (!res.ok || !data.permalink_url) {
          console.error(
            `  [ERROR] Meta API failed for ${targetObjectId}:`,
            data.error?.message || 'No permalink_url in response',
          );
          failed++;
          continue;
        }

        const normalized = normalizeFacebookPermalink(data.permalink_url);
        if (!normalized) {
          console.error(`  [ERROR] Fetched URL could not be normalized: ${data.permalink_url}`);
          failed++;
          continue;
        }

        await db.scheduledPost.update({
          where: { id: post.id },
          data: { facebookPermalink: normalized },
        });

        console.log(`  [OK] Updated permalink -> ${normalized}`);
        repaired++;
      } catch (err: any) {
        console.error(`  [ERROR] Exception repairing post ${post.id}:`, err?.message);
        failed++;
      }
    }

    console.log(`\n========================================`);
    console.log(`Total posts examined:    ${posts.length}`);
    console.log(`Permalinks needing fix:  ${candidates.length}`);
    console.log(`Repaired (${dryRun ? 'dry-run' : 'applied'}): ${repaired}`);
    console.log(`Failed:                  ${failed}`);
    console.log(`========================================\n`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error('[RepairFacebookPermalinks] Fatal error:', err);
  process.exit(1);
});
