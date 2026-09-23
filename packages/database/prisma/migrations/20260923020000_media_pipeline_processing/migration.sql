-- AlterEnum
ALTER TYPE "MediaStatus" ADD VALUE 'PROCESSING';

-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN "rawStorageKey" TEXT;
ALTER TABLE "MediaAsset" ADD COLUMN "processedStorageKey" TEXT;
ALTER TABLE "MediaAsset" ADD COLUMN "thumbnailStorageKey" TEXT;
ALTER TABLE "MediaAsset" ADD COLUMN "processingStatus" TEXT;
ALTER TABLE "MediaAsset" ADD COLUMN "processingError" TEXT;

-- Backfill rawStorageKey with storageKey for existing assets
UPDATE "MediaAsset" SET "rawStorageKey" = "storageKey" WHERE "rawStorageKey" IS NULL;
