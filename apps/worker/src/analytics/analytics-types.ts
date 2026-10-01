export type StageOutcome = 'SUCCEEDED' | 'FAILED' | 'SKIPPED';

export type PageAnalyticsSyncResult = {
  pageId: string;
  facebookPageId: string;
  followers: StageOutcome;
  posts: StageOutcome;
  views: StageOutcome;
  outcome: 'SUCCEEDED' | 'PARTIAL' | 'FAILED';
  error?: string;
};

export type RunnerReport = {
  runId: string;
  workspaceId: string;
  pagesTotal: number;
  pagesProcessed: number;
  pagesSucceeded: number;
  pagesPartial: number;
  pagesFailed: number;
  durationMs: number;
};
