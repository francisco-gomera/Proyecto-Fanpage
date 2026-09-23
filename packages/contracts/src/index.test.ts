import { describe, expect, it } from 'vitest';
import {
  canCommentAsPage,
  canPublishToPage,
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
});
