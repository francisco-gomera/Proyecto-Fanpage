-- AlterTable MediaAsset
ALTER TABLE "MediaAsset"
ADD COLUMN IF NOT EXISTS "processingGeneration" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "processingQueuedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "rawDeletedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "processedDeletedAt" TIMESTAMP(3);

-- AlterTable ScheduledPost
ALTER TABLE "ScheduledPost"
ADD COLUMN IF NOT EXISTS "publicationGroupId" TEXT,
ADD COLUMN IF NOT EXISTS "publishRequestedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "publishingStartedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "metaProcessingStartedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "metaCheckRound" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "lastProgressAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MediaAsset_status_processingLeaseUntil_idx" ON "MediaAsset"("status", "processingLeaseUntil");
CREATE INDEX IF NOT EXISTS "MediaAsset_status_processingQueuedAt_idx" ON "MediaAsset"("status", "processingQueuedAt");

CREATE INDEX IF NOT EXISTS "ScheduledPost_workspaceId_status_scheduledFor_id_idx" ON "ScheduledPost"("workspaceId", "status", "scheduledFor", "id");
CREATE INDEX IF NOT EXISTS "ScheduledPost_workspaceId_publishedAt_id_idx" ON "ScheduledPost"("workspaceId", "publishedAt", "id");
CREATE INDEX IF NOT EXISTS "ScheduledPost_workspaceId_createdAt_id_idx" ON "ScheduledPost"("workspaceId", "createdAt", "id");
CREATE INDEX IF NOT EXISTS "ScheduledPost_mediaAssetId_createdAt_id_idx" ON "ScheduledPost"("mediaAssetId", "createdAt", "id");
CREATE INDEX IF NOT EXISTS "ScheduledPost_status_updatedAt_idx" ON "ScheduledPost"("status", "updatedAt");
CREATE INDEX IF NOT EXISTS "ScheduledPost_workspaceId_publicationGroupId_idx" ON "ScheduledPost"("workspaceId", "publicationGroupId");

-- Backfill initial generation for videos (Fase 60)
UPDATE "MediaAsset"
SET "processingGeneration" = 1
WHERE "type" = 'VIDEO'
  AND "processingGeneration" = 0
  AND "status" IN ('UPLOADED', 'PROCESSING', 'VALIDATED', 'FAILED');
