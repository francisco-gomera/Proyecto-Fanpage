import { describe, expect, it } from 'vitest';
import { RedisThrottlerStorage } from './redis-throttler-storage';

describe('RedisThrottlerStorage (Fase 6)', () => {
  it('increments in-memory fallback correctly when Redis is not ready', async () => {
    const storage = new RedisThrottlerStorage();
    const key = 'test-client-ip';

    // First request
    const rec1 = await storage.increment(key, 60000, 5, 10000, 'default');
    expect(rec1.totalHits).toBe(1);
    expect(rec1.isBlocked).toBe(false);

    // Second request
    const rec2 = await storage.increment(key, 60000, 5, 10000, 'default');
    expect(rec2.totalHits).toBe(2);
    expect(rec2.isBlocked).toBe(false);

    // Exceed limit (3, 4, 5, 6)
    await storage.increment(key, 60000, 5, 10000, 'default');
    await storage.increment(key, 60000, 5, 10000, 'default');
    await storage.increment(key, 60000, 5, 10000, 'default');
    const rec6 = await storage.increment(key, 60000, 5, 10000, 'default');

    expect(rec6.totalHits).toBe(6);
    expect(rec6.isBlocked).toBe(true);
    expect(rec6.timeToBlockExpire).toBeGreaterThan(0);
  });
});
