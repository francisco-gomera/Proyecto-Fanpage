import '@fanpage/config';
import { PrismaClient } from '@fanpage/database';

async function main() {
  const apply = process.argv.includes('--apply');
  const dryRun = !apply || process.argv.includes('--dry-run');

  console.log(`[BackfillImageThumbnails] Starting (Mode: ${dryRun ? 'DRY-RUN' : 'APPLY'})...`);

  const db = new PrismaClient();

  try {
    const images = await db.mediaAsset.findMany({
      where: {
        type: 'IMAGE',
        status: 'VALIDATED',
        thumbnailStorageKey: null,
      },
    });

    console.log(`[Inspect] Found ${images.length} VALIDATED images without a thumbnailStorageKey.`);

    for (const img of images) {
      console.log(`\nMedia ID: ${img.id}`);
      console.log(`  Raw Key:       ${img.rawStorageKey ?? img.storageKey}`);
      console.log(`  Processed Key: ${img.processedStorageKey}`);

      if (dryRun) {
        console.log(`  [DRY-RUN] Would process image thumbnail for ${img.id}`);
        continue;
      }

      console.log(
        `  [INFO] Image preview can fallback to processedStorageKey or rawStorageKey automatically.`,
      );
    }

    console.log(`\n========================================`);
    console.log(`Total images examined: ${images.length}`);
    console.log(`Mode:                  ${dryRun ? 'DRY-RUN' : 'APPLY'}`);
    console.log(`========================================\n`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error('[BackfillImageThumbnails] Fatal error:', err);
  process.exit(1);
});
