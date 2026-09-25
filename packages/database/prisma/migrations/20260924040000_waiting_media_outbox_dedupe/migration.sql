-- AlterEnum
ALTER TYPE "PostStatus" ADD VALUE 'WAITING_MEDIA';

-- AlterTable
ALTER TABLE "OutboxEvent" ADD COLUMN "dedupeKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_dedupeKey_key" ON "OutboxEvent"("dedupeKey");
