-- CreateEnum AnalyticsSyncStatus
DO $$ BEGIN
  CREATE TYPE "AnalyticsSyncStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- CreateEnum AnalyticsSyncTrigger
DO $$ BEGIN
  CREATE TYPE "AnalyticsSyncTrigger" AS ENUM ('MANUAL', 'SCHEDULED', 'INITIAL_BACKFILL');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- AlterTable FacebookPage
ALTER TABLE "FacebookPage"
ADD COLUMN IF NOT EXISTS "analyticsLastSyncedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "analyticsBackfilledAt" TIMESTAMP(3);

-- CreateTable AnalyticsSyncRun
CREATE TABLE IF NOT EXISTS "AnalyticsSyncRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "requestedByUserId" TEXT,
    "requestedPageId" TEXT,
    "trigger" "AnalyticsSyncTrigger" NOT NULL,
    "status" "AnalyticsSyncStatus" NOT NULL DEFAULT 'PENDING',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "heartbeatAt" TIMESTAMP(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "pagesTotal" INTEGER NOT NULL DEFAULT 0,
    "pagesProcessed" INTEGER NOT NULL DEFAULT 0,
    "pagesSucceeded" INTEGER NOT NULL DEFAULT 0,
    "pagesPartial" INTEGER NOT NULL DEFAULT 0,
    "pagesFailed" INTEGER NOT NULL DEFAULT 0,
    "followersSucceeded" INTEGER NOT NULL DEFAULT 0,
    "postsSucceeded" INTEGER NOT NULL DEFAULT 0,
    "viewsSucceeded" INTEGER NOT NULL DEFAULT 0,
    "errorSummary" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnalyticsSyncRun_pkey" PRIMARY KEY ("id")
);

-- Indexes for AnalyticsSyncRun
CREATE INDEX IF NOT EXISTS "AnalyticsSyncRun_workspaceId_requestedAt_idx" ON "AnalyticsSyncRun"("workspaceId", "requestedAt");
CREATE INDEX IF NOT EXISTS "AnalyticsSyncRun_status_requestedAt_idx" ON "AnalyticsSyncRun"("status", "requestedAt");

-- Partial Unique Index (P0.1: only one active run per workspace)
CREATE UNIQUE INDEX IF NOT EXISTS "AnalyticsSyncRun_workspace_active_key"
ON "AnalyticsSyncRun" ("workspaceId")
WHERE "status" IN ('PENDING', 'RUNNING');

-- ForeignKey
DO $$ BEGIN
  ALTER TABLE "AnalyticsSyncRun"
    ADD CONSTRAINT "AnalyticsSyncRun_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
