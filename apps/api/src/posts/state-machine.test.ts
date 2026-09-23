import { describe, expect, it } from 'vitest';
import { canTransition } from './state-machine';

describe('post state machine', () => {
  it('allows the happy path', () => expect(canTransition('QUEUED', 'PUBLISHING')).toBe(true));
  it('allows transition to PUBLISH_UNKNOWN from PUBLISHING on network ambiguity', () =>
    expect(canTransition('PUBLISHING', 'PUBLISH_UNKNOWN')).toBe(true));
  it('allows transition from PUBLISH_UNKNOWN to PUBLISHED upon reconciliation', () =>
    expect(canTransition('PUBLISH_UNKNOWN', 'PUBLISHED')).toBe(true));
  it('allows transition from PUBLISH_UNKNOWN to PUBLISH_FAILED when not found on Meta', () =>
    expect(canTransition('PUBLISH_UNKNOWN', 'PUBLISH_FAILED')).toBe(true));
  it('forbids blind requeuing from PUBLISH_UNKNOWN without reconciliation', () =>
    expect(canTransition('PUBLISH_UNKNOWN', 'QUEUED')).toBe(false));
  it('prevents publishing twice', () =>
    expect(canTransition('COMPLETED', 'PUBLISHING')).toBe(false));
});
