import { describe, expect, it, vi } from 'vitest';
import { createRedisClient } from './redis-client';

vi.mock('ioredis', () => {
  return {
    default: class MockIORedis {
      public url: string;
      public options: any;
      private listeners: Record<string, ((...args: any[]) => void)[]> = {};

      constructor(url: string, options: any) {
        this.url = url;
        this.options = options;
      }

      on(event: string, handler: (...args: any[]) => void) {
        if (!this.listeners[event]) this.listeners[event] = [];
        this.listeners[event].push(handler);
        return this;
      }

      emit(event: string, ...args: any[]) {
        if (this.listeners[event]) {
          for (const handler of this.listeners[event]) {
            handler(...args);
          }
        }
      }
    },
  };
});

describe('createRedisClient', () => {
  it('configures TLS SNI servername when protocol is rediss:', () => {
    const client = createRedisClient('rediss://default:secret@redis-cluster.northflank.app:6379', {
      lazyConnect: true,
      label: 'TestTls',
    }) as any;

    expect(client.options.lazyConnect).toBe(true);
    expect(client.options.maxRetriesPerRequest).toBeNull();
    expect(client.options.tls).toBeDefined();
    expect(client.options.tls.servername).toBe('redis-cluster.northflank.app');
    expect(client.options.tls.rejectUnauthorized).toBeUndefined(); // Must NOT disable verification
  });

  it('does not add tls when protocol is redis:', () => {
    const client = createRedisClient('redis://localhost:6379', {
      label: 'TestPlain',
    }) as any;

    expect(client.options.lazyConnect).toBe(false);
    expect(client.options.maxRetriesPerRequest).toBeNull();
    expect(client.options.tls).toBeUndefined();
  });

  it('attaches error, ready, and reconnecting listeners', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const client = createRedisClient('rediss://default:secret@redis.northflank.app:6379', {
      label: 'DiagnosticsTest',
    }) as any;

    // Emitting error should be caught by attached listener and not throw Unhandled error event
    expect(() => {
      client.emit('error', new Error('read ECONNRESET'));
    }).not.toThrow();

    expect(warnSpy).toHaveBeenCalledWith('[DiagnosticsTest] connection error:', 'read ECONNRESET');

    client.emit('ready');
    expect(logSpy).toHaveBeenCalledWith('[DiagnosticsTest] connection ready');

    client.emit('reconnecting');
    expect(warnSpy).toHaveBeenCalledWith('[DiagnosticsTest] reconnecting');

    warnSpy.mockRestore();
    logSpy.mockRestore();
  });
});
