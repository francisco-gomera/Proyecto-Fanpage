import 'reflect-metadata';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { OutboxService } from './outbox.service';

describe('OutboxService (Fase 5)', () => {
  let prisma: any;
  let service: OutboxService;

  beforeEach(() => {
    prisma = {
      outboxEvent: {
        create: vi
          .fn()
          .mockImplementation(({ data }) => Promise.resolve({ ...data, id: 'evt-123' })),
      },
    };
    service = new OutboxService(prisma);
  });

  it('creates an outbox event within a transaction client', async () => {
    const tx = {
      outboxEvent: {
        create: vi
          .fn()
          .mockImplementation(({ data }) => Promise.resolve({ ...data, id: 'tx-evt-1' })),
      },
    };

    const scheduledDate = new Date('2026-09-23T15:00:00Z');
    const result = await service.createEvent(tx as any, {
      eventType: 'POST_PUBLISH',
      aggregateType: 'ScheduledPost',
      aggregateId: 'post-1',
      payload: {
        postId: 'post-1',
        revision: 1,
        scheduledFor: scheduledDate.toISOString(),
      },
      scheduledFor: scheduledDate,
    });

    expect(result.id).toBe('tx-evt-1');
    expect(tx.outboxEvent.create).toHaveBeenCalledWith({
      data: {
        eventType: 'POST_PUBLISH',
        aggregateType: 'ScheduledPost',
        aggregateId: 'post-1',
        payload: {
          postId: 'post-1',
          revision: 1,
          scheduledFor: scheduledDate.toISOString(),
        },
        scheduledFor: scheduledDate,
        status: 'PENDING',
      },
    });
  });

  it('safely handles notifyRelay when redis is null or unconfigured', () => {
    expect(() => service.notifyRelay()).not.toThrow();
  });
});
