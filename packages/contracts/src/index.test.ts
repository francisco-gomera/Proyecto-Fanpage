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
    const {
      canUseFacebookAnalytics,
      resolveAnalyticsAvailability,
      analyticsSyncRequestSchema,
    } = await import('./index.js');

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
});
