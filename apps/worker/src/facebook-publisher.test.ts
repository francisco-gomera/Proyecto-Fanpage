import { describe, expect, it } from 'vitest';
import { MetaFacebookPublisher } from './facebook-publisher';
describe('publisher contract', () => {
  it('exposes independent comment operation', () =>
    expect(typeof new MetaFacebookPublisher().publishPageComment).toBe('function'));
});
