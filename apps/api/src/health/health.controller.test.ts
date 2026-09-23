import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  let controller: HealthController;
  let mockHealthService: any;

  beforeEach(() => {
    mockHealthService = {
      checkLiveness: vi.fn().mockReturnValue({
        status: 'ok',
        timestamp: '2026-09-23T12:00:00.000Z',
        uptime: 123.4,
      }),
      checkReadiness: vi.fn().mockResolvedValue({
        status: 'ok',
        timestamp: '2026-09-23T12:00:00.000Z',
        uptime: 123.4,
        checks: {
          database: { status: 'up', latencyMs: 2 },
          redis: { status: 'up', latencyMs: 1 },
        },
      }),
    };
    controller = new HealthController(mockHealthService);
  });

  it('delegates liveness to health service on live() and liveness()', () => {
    const live = controller.live();
    const liveness = controller.liveness();

    expect(live.status).toBe('ok');
    expect(liveness.status).toBe('ok');
    expect(mockHealthService.checkLiveness).toHaveBeenCalledTimes(2);
  });

  it('delegates readiness to health service on root(), ready(), and readiness()', async () => {
    const r1 = await controller.root();
    const r2 = await controller.ready();
    const r3 = await controller.readiness();

    expect(r1.status).toBe('ok');
    expect(r2.status).toBe('ok');
    expect(r3.status).toBe('ok');
    expect(mockHealthService.checkReadiness).toHaveBeenCalledTimes(3);
  });
});
