import { describe, expect, it } from 'vitest';
import { createPostSchema, jobIds } from './index.js';
describe('contracts', () => {
  it('builds deterministic job ids', () => expect(jobIds.comment('p1', 3)).toBe('comment:p1:3'));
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
});
