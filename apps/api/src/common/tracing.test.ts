import 'reflect-metadata';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { StructuredLogger, createHttpLoggingMiddleware } from '@fanpage/logger';
import { HealthController } from '../health/health.controller';
import { HealthService } from '../health/health.service';
import { PrismaService } from './prisma.service';

const mockPrisma = {
  $queryRaw: vi.fn().mockResolvedValue([{ 1: 1 }]),
};

const mockRedis = {
  ping: vi.fn().mockResolvedValue('PONG'),
  quit: vi.fn().mockResolvedValue('OK'),
};

@Module({
  controllers: [HealthController],
  providers: [
    { provide: PrismaService, useValue: mockPrisma },
    {
      provide: HealthService,
      useFactory: (prisma: PrismaService) => new HealthService(prisma, mockRedis as any),
      inject: [PrismaService],
    },
  ],
})
class TracingTestModule {}

describe('HTTP Tracing, Correlation IDs, and Health Integration', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const logger = new StructuredLogger({ minLevel: 'error' });
    app = await NestFactory.create(TracingTestModule, { logger: false });
    app.setGlobalPrefix('v1');
    app.use(createHttpLoggingMiddleware(logger));
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('generates a new x-request-id if not provided', async () => {
    const response = await fetch(`${baseUrl}/v1/health/live`);
    expect(response.status).toBe(200);
    const reqId = response.headers.get('x-request-id');
    expect(reqId).toBeDefined();
    expect(typeof reqId).toBe('string');
    expect(reqId?.length).toBeGreaterThan(10);
    const body = await response.json();
    expect(body.status).toBe('ok');
  });

  it('preserves incoming x-request-id header across request lifecycle', async () => {
    const customId = 'trace-corr-id-987654321';
    const response = await fetch(`${baseUrl}/v1/health/live`, {
      headers: { 'x-request-id': customId },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toBe(customId);
  });

  it('executes full health check and returns dependency latencies', async () => {
    const response = await fetch(`${baseUrl}/v1/health/ready`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.status).toBe('ok');
    expect(body.checks.database.status).toBe('up');
    expect(typeof body.checks.database.latencyMs).toBe('number');
    expect(body.checks.redis.status).toBe('up');
    expect(typeof body.checks.redis.latencyMs).toBe('number');
  });
});
