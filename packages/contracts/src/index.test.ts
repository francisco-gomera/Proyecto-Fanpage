import { describe, expect, it } from 'vitest';
import {
  canCommentAsPage,
  canPublishToPage,
  canAnalyzePage,
  analyticsQuerySchema,
  createPostBatchSchema,
  createPostSchema,
  jobIds,
  selectPagesSchema,
} from './index.js';
describe('contracts', () => {
  it('builds deterministic job ids', () => {
    expect(jobIds.comment('p1', 3)).toBe('comment-p1-3');
    expect(jobIds.processMedia('m1')).toBe('media-process-m1');
  });
  it('accepts IANA zones and trims empty comments', () =>
    expect(
      createPostSchema.parse({
        facebookPageId: 'p',
        mediaAssetId: 'm',
        timezone: 'America/La_Paz',
        firstComment: '  ',
      }).firstComment,
    ).toBeNull());
  it('rejects invalid zones', () =>
    expect(() =>
      createPostSchema.parse({ facebookPageId: 'p', mediaAssetId: 'm', timezone: 'Mars/Base' }),
    ).toThrow());
  it('centralizes Page capabilities', () => {
    expect(canPublishToPage(['CREATE_CONTENT'])).toBe(true);
    expect(canCommentAsPage(['MODERATE'])).toBe(true);
    expect(canPublishToPage(['ANALYZE'])).toBe(false);
    expect(canAnalyzePage(['ANALYZE'])).toBe(true);
    expect(canAnalyzePage(['CREATE_CONTENT'])).toBe(false);
  });
  it('validates analytics queries with default 28 days', () => {
    expect(analyticsQuerySchema.parse({})).toEqual({ days: 28 });
    expect(analyticsQuerySchema.parse({ days: '7', pageId: 'pg-1' })).toEqual({
      days: 7,
      pageId: 'pg-1',
    });
    expect(analyticsQuerySchema.parse({ days: 90 })).toEqual({ days: 90 });
    expect(() => analyticsQuerySchema.parse({ days: 14 })).toThrow();
  });
  it('validates combined analytics permissions and availability states', async () => {
    const { canUseFacebookAnalytics, resolveAnalyticsAvailability, analyticsSyncRequestSchema } =
      await import('./index.js');

    expect(
      canUseFacebookAnalytics({
        grantedTasks: ['ANALYZE'],
        grantedScopes: ['read_insights'],
      }),
    ).toBe(true);

    expect(
      canUseFacebookAnalytics({
        grantedTasks: ['CREATE_CONTENT'],
        grantedScopes: ['read_insights'],
      }),
    ).toBe(false);

    expect(
      canUseFacebookAnalytics({
        grantedTasks: ['ANALYZE'],
        grantedScopes: ['pages_show_list'],
      }),
    ).toBe(false);

    expect(
      resolveAnalyticsAvailability({
        accessStatus: 'ACTIVE',
        grantedTasks: ['ANALYZE'],
        grantedScopes: ['read_insights'],
      }),
    ).toBe('AVAILABLE');

    expect(
      resolveAnalyticsAvailability({
        accessStatus: 'ACTIVE',
        grantedTasks: ['ANALYZE'],
        grantedScopes: ['pages_show_list'],
      }),
    ).toBe('MISSING_READ_INSIGHTS');

    expect(
      resolveAnalyticsAvailability({
        accessStatus: 'ACTIVE',
        grantedTasks: ['CREATE_CONTENT'],
        grantedScopes: ['read_insights'],
      }),
    ).toBe('MISSING_ANALYZE_TASK');

    expect(
      resolveAnalyticsAvailability({
        accessStatus: 'ACCESS_LOST',
        grantedTasks: ['ANALYZE'],
        grantedScopes: ['read_insights'],
      }),
    ).toBe('ACCESS_LOST');

    expect(analyticsSyncRequestSchema.parse({})).toEqual({});
    expect(analyticsSyncRequestSchema.parse({ pageId: 'p123' })).toEqual({ pageId: 'p123' });
    expect(() => analyticsSyncRequestSchema.parse({ pageId: '' })).toThrow();
  });
  it('rejects duplicate onboarding selection', () =>
    expect(() => selectPagesSchema.parse({ pageIds: ['p1', 'p1'] })).toThrow());
  it('validates batch destinations and scheduling intent', () => {
    const common = {
      mediaAssetId: 'm1',
      message: 'Historia',
      timezone: 'America/La_Paz',
    };
    expect(
      createPostBatchSchema.parse({
        ...common,
        facebookPageIds: ['p1', 'p2'],
        publishNow: true,
      }).facebookPageIds,
    ).toEqual(['p1', 'p2']);
    expect(() =>
      createPostBatchSchema.parse({
        ...common,
        facebookPageIds: ['p1', 'p1'],
        publishNow: true,
      }),
    ).toThrow();
    expect(() =>
      createPostBatchSchema.parse({
        ...common,
        facebookPageIds: ['p1'],
        publishNow: false,
      }),
    ).toThrow();
  });

  it('normalizes Facebook permalinks according to Phase 31 requirements', async () => {
    const { normalizeFacebookPermalink } = await import('./index.js');

    expect(normalizeFacebookPermalink('/123/posts/456')).toBe(
      'https://www.facebook.com/123/posts/456',
    );
    expect(normalizeFacebookPermalink('www.facebook.com/123')).toBe('https://www.facebook.com/123');
    expect(normalizeFacebookPermalink('facebook.com/123')).toBe('https://facebook.com/123');
    expect(normalizeFacebookPermalink('https://www.facebook.com/123')).toBe(
      'https://www.facebook.com/123',
    );
    expect(normalizeFacebookPermalink('https://m.facebook.com/123')).toBe(
      'https://m.facebook.com/123',
    );
    expect(normalizeFacebookPermalink('https://fb.watch/abc')).toBe('https://fb.watch/abc');
    expect(normalizeFacebookPermalink('fb.watch/abc')).toBe('https://fb.watch/abc');
    expect(normalizeFacebookPermalink('http://facebook.com')).toBeNull();
    expect(normalizeFacebookPermalink('javascript:alert(1)')).toBeNull();
    expect(normalizeFacebookPermalink('https://evil.com')).toBeNull();
    expect(normalizeFacebookPermalink('/v1/posts/abc')).toBe(
      'https://www.facebook.com/v1/posts/abc',
    );
    expect(normalizeFacebookPermalink(null)).toBeNull();
    expect(normalizeFacebookPermalink(undefined)).toBeNull();
    expect(normalizeFacebookPermalink('')).toBeNull();
    expect(normalizeFacebookPermalink('   ')).toBeNull();
  });

  it('handles isAiGenerated defaults and preserves it on partial updatePostSchema', async () => {
    const { updatePostSchema } = await import('./index.js');

    const created = createPostSchema.parse({
      facebookPageId: 'p1',
      mediaAssetId: 'm1',
      timezone: 'America/La_Paz',
    });
    expect(created.isAiGenerated).toBe(false);

    const createdAi = createPostBatchSchema.parse({
      facebookPageIds: ['p1', 'p2'],
      mediaAssetId: 'm1',
      timezone: 'America/La_Paz',
      publishNow: true,
      isAiGenerated: true,
    });
    expect(createdAi.isAiGenerated).toBe(true);

    // Omitting isAiGenerated during PATCH must keep it undefined, never reset to false
    const partialUpdate = updatePostSchema.parse({ message: 'Actualizado' });
    expect(partialUpdate.isAiGenerated).toBeUndefined();
    expect('isAiGenerated' in partialUpdate).toBe(false);
  });

  it('validates Reel video metadata and 24h rolling quota accurately', async () => {
    const { validateReelVideoMetadata, countAiReelsInRolling24hWindow } =
      await import('./index.js');

    expect(
      validateReelVideoMetadata({
        type: 'VIDEO',
        width: 1080,
        height: 1920,
        durationMs: 15000,
        fps: 30,
      }),
    ).toEqual({ valid: true });

    expect(
      validateReelVideoMetadata({
        type: 'IMAGE',
        width: 1080,
        height: 1920,
        durationMs: 15000,
        fps: 30,
      }),
    ).toMatchObject({ valid: false, code: 'REEL_REQUIRES_VIDEO' });

    expect(
      validateReelVideoMetadata({
        type: 'VIDEO',
        width: 1920,
        height: 1080,
        durationMs: 15000,
        fps: 30,
      }),
    ).toMatchObject({ valid: false, code: 'REEL_INVALID_ASPECT_RATIO' });

    expect(
      validateReelVideoMetadata({
        type: 'VIDEO',
        width: 360,
        height: 640,
        durationMs: 15000,
        fps: 30,
      }),
    ).toMatchObject({ valid: false, code: 'REEL_RESOLUTION_TOO_LOW' });

    expect(
      validateReelVideoMetadata({
        type: 'VIDEO',
        width: 720,
        height: 1280,
        durationMs: 2500,
        fps: 30,
      }),
    ).toMatchObject({ valid: false, code: 'REEL_INVALID_DURATION' });

    expect(
      validateReelVideoMetadata({
        type: 'VIDEO',
        width: 720,
        height: 1280,
        durationMs: 95000,
        fps: 30,
      }),
    ).toMatchObject({ valid: false, code: 'REEL_INVALID_DURATION' });

    expect(
      validateReelVideoMetadata({
        type: 'VIDEO',
        width: 720,
        height: 1280,
        durationMs: 15000,
        fps: 15,
      }),
    ).toMatchObject({ valid: false, code: 'REEL_INVALID_FPS' });

    expect(
      validateReelVideoMetadata({
        type: 'VIDEO',
        width: 720,
        height: 1280,
        durationMs: 15000,
        fps: 75,
      }),
    ).toMatchObject({ valid: false, code: 'REEL_INVALID_FPS' });

    const now = new Date('2026-12-14T12:00:00Z');
    const thirtyRecent = Array.from(
      { length: 30 },
      (_, idx) => new Date(now.getTime() - idx * 60_000),
    );
    expect(countAiReelsInRolling24hWindow(thirtyRecent, now)).toEqual({
      used: 30,
      remaining: 0,
      exceeded: true,
    });

    const olderThan24h = new Date(now.getTime() - 25 * 60 * 60 * 1000);
    expect(countAiReelsInRolling24hWindow([olderThan24h], now)).toEqual({
      used: 0,
      remaining: 30,
      exceeded: false,
    });
  });

  it('parses and formats Facebook Page post IDs consistently', async () => {
    const { parseCompositeFacebookId, formatFacebookPagePostId } = await import('./index.js');

    expect(parseCompositeFacebookId('1420558237818608_122113320399561795')).toEqual({
      prefix: '1420558237818608',
      objectId: '122113320399561795',
    });
    expect(parseCompositeFacebookId('122112824403563097')).toBeNull();
    expect(parseCompositeFacebookId('fb_post_1')).toBeNull();

    expect(formatFacebookPagePostId('1528313347029165', '122112824403563097')).toBe(
      '1528313347029165_122112824403563097',
    );
    expect(
      formatFacebookPagePostId('1528313347029165', '1528313347029165_122112824403563097'),
    ).toBe('1528313347029165_122112824403563097');
    expect(formatFacebookPagePostId('1528313347029165', null)).toBeNull();
  });
});
