import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HealthService } from './health.service';
import { ServiceUnavailableException } from '@nestjs/common';

describe('HealthService', () => {
  let mockPrisma: any;
  let mockRedis: any;

  beforeEach(() => {
    mockPrisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ 1: 1 }]),
    };
    mockRedis = {
      ping: vi.fn().mockResolvedValue('PONG'),
      quit: vi.fn().mockResolvedValue('OK'),
    };
  });

  it('returns ok for liveness check immediately', () => {
    const service = new HealthService(mockPrisma, mockRedis);
    const result = service.checkLiveness();
    expect(result.status).toBe('ok');
    expect(result.timestamp).toBeDefined();
    expect(result.uptime).toBeGreaterThanOrEqual(0);
  });

  it('returns ok with latency metrics when database and redis are healthy', async () => {
    const service = new HealthService(mockPrisma, mockRedis);
    const result = await service.checkReadiness();

    expect(result.status).toBe('ok');
    expect(result.checks.database.status).toBe('up');
    expect(typeof result.checks.database.latencyMs).toBe('number');
    expect(result.checks.redis.status).toBe('up');
    expect(typeof result.checks.redis.latencyMs).toBe('number');
    expect(mockPrisma.$queryRaw).toHaveBeenCalled();
    expect(mockRedis.ping).toHaveBeenCalled();
  });

  it('throws ServiceUnavailableException when database is down', async () => {
    mockPrisma.$queryRaw.mockRejectedValue(new Error('Connection lost'));
    const service = new HealthService(mockPrisma, mockRedis);

    await expect(service.checkReadiness()).rejects.toThrow(ServiceUnavailableException);

    try {
      await service.checkReadiness();
    } catch (err: any) {
      const resp = err.getResponse();
      expect(resp.status).toBe('error');
      expect(resp.checks.database.status).toBe('down');
      expect(resp.checks.database.error).toBe('Connection lost');
      expect(resp.checks.redis.status).toBe('up');
    }
  });

  it('throws ServiceUnavailableException when redis is down', async () => {
    mockRedis.ping.mockRejectedValue(new Error('Redis connection refused'));
    const service = new HealthService(mockPrisma, mockRedis);

    await expect(service.checkReadiness()).rejects.toThrow(ServiceUnavailableException);

    try {
      await service.checkReadiness();
    } catch (err: any) {
      const resp = err.getResponse();
      expect(resp.status).toBe('error');
      expect(resp.checks.database.status).toBe('up');
      expect(resp.checks.redis.status).toBe('down');
      expect(resp.checks.redis.error).toBe('Redis connection refused');
    }
  });
});
