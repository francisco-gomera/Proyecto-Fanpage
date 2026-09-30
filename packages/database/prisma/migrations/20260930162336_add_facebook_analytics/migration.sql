-- CreateTable FacebookPageAnalyticsDaily
CREATE TABLE IF NOT EXISTS "FacebookPageAnalyticsDaily" (
    "id" TEXT NOT NULL,
    "facebookPageId" TEXT NOT NULL,
    "metricDate" TIMESTAMP(3) NOT NULL,
    "followersCount" INTEGER,
    "viewsCount" BIGINT,
    "collectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FacebookPageAnalyticsDaily_pkey" PRIMARY KEY ("id")
);

-- CreateTable FacebookPageContentMetric
CREATE TABLE IF NOT EXISTS "FacebookPageContentMetric" (
    "id" TEXT NOT NULL,
    "facebookPageId" TEXT NOT NULL,
    "providerPostId" TEXT NOT NULL,
    "providerCreatedAt" TIMESTAMP(3) NOT NULL,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "lastSyncedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FacebookPageContentMetric_pkey" PRIMARY KEY ("id")
);

-- Indexes for FacebookPageAnalyticsDaily
CREATE INDEX IF NOT EXISTS "FacebookPageAnalyticsDaily_metricDate_idx" ON "FacebookPageAnalyticsDaily"("metricDate");
CREATE INDEX IF NOT EXISTS "FacebookPageAnalyticsDaily_facebookPageId_metricDate_idx" ON "FacebookPageAnalyticsDaily"("facebookPageId", "metricDate");
CREATE UNIQUE INDEX IF NOT EXISTS "FacebookPageAnalyticsDaily_facebookPageId_metricDate_key" ON "FacebookPageAnalyticsDaily"("facebookPageId", "metricDate");

-- Indexes for FacebookPageContentMetric
CREATE INDEX IF NOT EXISTS "FacebookPageContentMetric_facebookPageId_providerCreatedAt_idx" ON "FacebookPageContentMetric"("facebookPageId", "providerCreatedAt");
CREATE UNIQUE INDEX IF NOT EXISTS "FacebookPageContentMetric_facebookPageId_providerPostId_key" ON "FacebookPageContentMetric"("facebookPageId", "providerPostId");

-- ForeignKeys
DO $$ BEGIN
  ALTER TABLE "FacebookPageAnalyticsDaily"
    ADD CONSTRAINT "FacebookPageAnalyticsDaily_facebookPageId_fkey"
    FOREIGN KEY ("facebookPageId") REFERENCES "FacebookPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "FacebookPageContentMetric"
    ADD CONSTRAINT "FacebookPageContentMetric_facebookPageId_fkey"
    FOREIGN KEY ("facebookPageId") REFERENCES "FacebookPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
