-- AlterTable
ALTER TABLE "MediaAsset"
ADD COLUMN IF NOT EXISTS "processingLeaseId" TEXT,
ADD COLUMN IF NOT EXISTS "processingLeaseUntil" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "processingStartedAt" TIMESTAMP(3);
