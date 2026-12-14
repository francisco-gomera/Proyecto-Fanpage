-- AlterTable MediaAsset
ALTER TABLE "MediaAsset"
ADD COLUMN IF NOT EXISTS "fps" DOUBLE PRECISION;

-- AlterTable ScheduledPost
ALTER TABLE "ScheduledPost"
ADD COLUMN IF NOT EXISTS "isAiGenerated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "metaUploadVideoId" TEXT,
ADD COLUMN IF NOT EXISTS "metaUploadPhase" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ScheduledPost_facebookPageId_isAiGenerated_status_idx"
ON "ScheduledPost"("facebookPageId", "isAiGenerated", "status");
