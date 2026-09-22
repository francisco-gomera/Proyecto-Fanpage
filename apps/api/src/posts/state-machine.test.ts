import { describe, expect, it } from 'vitest';
import { canTransition } from './state-machine';
describe('post state machine', () => {
  it('allows the happy path', () => expect(canTransition('QUEUED', 'PUBLISHING')).toBe(true));
  it('prevents publishing twice', () =>
    expect(canTransition('COMPLETED', 'PUBLISHING')).toBe(false));
});
