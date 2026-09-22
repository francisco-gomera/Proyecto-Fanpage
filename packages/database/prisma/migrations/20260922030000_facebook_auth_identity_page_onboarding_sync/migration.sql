CREATE TYPE "AuthProvider" AS ENUM ('FACEBOOK', 'GOOGLE', 'EMAIL');
CREATE TYPE "MetaAuthIntent" AS ENUM ('SIGNUP_OR_LOGIN', 'REAUTHORIZE');
CREATE TYPE "PageSelectionStatus" AS ENUM ('AVAILABLE', 'SELECTED', 'DISABLED');
CREATE TYPE "PageAccessStatus" AS ENUM ('ACTIVE', 'ACCESS_LOST', 'TOKEN_ERROR');
CREATE TYPE "PageSyncStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'FAILED');
CREATE TYPE "PageSyncTrigger" AS ENUM ('ONBOARDING', 'MANUAL', 'REAUTHORIZE', 'SYSTEM');

ALTER TABLE "User"
  ADD COLUMN "pictureUrl" TEXT,
  ADD COLUMN "onboardingCompletedAt" TIMESTAMP(3);

CREATE TABLE "AuthIdentity" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "provider" "AuthProvider" NOT NULL,
  "providerUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuthIdentity_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AuthIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "MetaConnection"
    GROUP BY "metaUserId"
    HAVING COUNT(DISTINCT "userId") > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate Meta user IDs across users; manual identity resolution required';
  END IF;
END $$;

INSERT INTO "AuthIdentity" ("id", "userId", "provider", "providerUserId")
SELECT 'legacy_' || md5(random()::text || clock_timestamp()::text || "id"), "userId", 'FACEBOOK', "metaUserId"
FROM "MetaConnection"
ON CONFLICT DO NOTHING;

CREATE UNIQUE INDEX "AuthIdentity_provider_providerUserId_key" ON "AuthIdentity"("provider", "providerUserId");
CREATE INDEX "AuthIdentity_userId_idx" ON "AuthIdentity"("userId");

ALTER TABLE "OAuthState"
  ADD COLUMN "intent" "MetaAuthIntent" NOT NULL DEFAULT 'SIGNUP_OR_LOGIN',
  ADD COLUMN "userId" TEXT;

ALTER TABLE "FacebookPage"
  ADD COLUMN "selectionStatus" "PageSelectionStatus" NOT NULL DEFAULT 'AVAILABLE',
  ADD COLUMN "accessStatus" "PageAccessStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "selectedAt" TIMESTAMP(3),
  ADD COLUMN "lastSeenAt" TIMESTAMP(3),
  ADD COLUMN "accessLostAt" TIMESTAMP(3);

UPDATE "FacebookPage"
SET
  "selectionStatus" = CASE WHEN "status" = 'ACTIVE' THEN 'SELECTED'::"PageSelectionStatus" ELSE 'AVAILABLE'::"PageSelectionStatus" END,
  "accessStatus" = CASE
    WHEN "status" = 'ACTIVE' THEN 'ACTIVE'::"PageAccessStatus"
    WHEN "status" = 'PERMISSION_ERROR' THEN 'TOKEN_ERROR'::"PageAccessStatus"
    ELSE 'ACCESS_LOST'::"PageAccessStatus"
  END,
  "selectedAt" = CASE WHEN "status" = 'ACTIVE' THEN COALESCE("lastSyncedAt", "createdAt") ELSE NULL END,
  "lastSeenAt" = COALESCE("lastSyncedAt", "updatedAt"),
  "accessLostAt" = CASE WHEN "status" = 'DISCONNECTED' THEN "updatedAt" ELSE NULL END;

DROP INDEX "FacebookPage_workspaceId_facebookPageId_key";
DROP INDEX "FacebookPage_metaConnectionId_idx";
DROP INDEX "FacebookPage_status_idx";
ALTER TABLE "FacebookPage" DROP COLUMN "status";
DROP TYPE "FacebookPageStatus";

CREATE UNIQUE INDEX "FacebookPage_metaConnectionId_facebookPageId_key" ON "FacebookPage"("metaConnectionId", "facebookPageId");
CREATE INDEX "FacebookPage_workspaceId_selectionStatus_accessStatus_idx" ON "FacebookPage"("workspaceId", "selectionStatus", "accessStatus");
CREATE INDEX "FacebookPage_metaConnectionId_lastSeenAt_idx" ON "FacebookPage"("metaConnectionId", "lastSeenAt");

CREATE TABLE "PageSyncRun" (
  "id" TEXT NOT NULL,
  "metaConnectionId" TEXT NOT NULL,
  "trigger" "PageSyncTrigger" NOT NULL,
  "status" "PageSyncStatus" NOT NULL DEFAULT 'RUNNING',
  "discoveredCount" INTEGER NOT NULL DEFAULT 0,
  "addedCount" INTEGER NOT NULL DEFAULT 0,
  "updatedCount" INTEGER NOT NULL DEFAULT 0,
  "accessLostCount" INTEGER NOT NULL DEFAULT 0,
  "restoredCount" INTEGER NOT NULL DEFAULT 0,
  "errorCode" TEXT,
  "errorMessage" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "PageSyncRun_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PageSyncRun_metaConnectionId_fkey" FOREIGN KEY ("metaConnectionId") REFERENCES "MetaConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PageSyncRun_metaConnectionId_startedAt_idx" ON "PageSyncRun"("metaConnectionId", "startedAt");
CREATE UNIQUE INDEX "PageSyncRun_one_running_per_connection" ON "PageSyncRun"("metaConnectionId") WHERE "status" = 'RUNNING';
