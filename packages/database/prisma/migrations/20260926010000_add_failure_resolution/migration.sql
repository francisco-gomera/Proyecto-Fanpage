-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "FailureResolution" AS ENUM ('NONE', 'IGNORED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- AlterTable
ALTER TABLE "ScheduledPost"
ADD COLUMN IF NOT EXISTS "failureResolution" "FailureResolution" NOT NULL DEFAULT 'NONE',
ADD COLUMN IF NOT EXISTS "failureResolvedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "failureResolvedByUserId" TEXT;
