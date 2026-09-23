import { describe, it, expect } from 'vitest';
import {
  redactSensitiveData,
  runWithTraceContext,
  getTraceContext,
  setTraceContext,
  StructuredLogger,
  createHttpLoggingMiddleware,
  type LogLevel,
} from './index.js';

describe('@fanpage/logger - Sanitization & Redaction', () => {
  it('redacts exact sensitive keys case-insensitively', () => {
    const input = {
      Authorization: 'Bearer super-secret-token',
      access_token: 'meta_access_token_12345',
      PASSWORD: 'myPassword123',
      cookie: 'session=abc',
      safeField: 'normal value',
    };
    const result = redactSensitiveData(input) as Record<string, unknown>;
    expect(result.Authorization).toBe('[REDACTED]');
    expect(result.access_token).toBe('[REDACTED]');
    expect(result.PASSWORD).toBe('[REDACTED]');
    expect(result.cookie).toBe('[REDACTED]');
    expect(result.safeField).toBe('normal value');
  });

  it('redacts sensitive substring keys while preserving safe keys like keyVersion and storageKey', () => {
    const input = {
      userToken: 'token-val',
      apiSecretKey: 'secret-val',
      keyVersion: 1,
      encryptionKeyVersion: 2,
      storageKey: 'uploads/media/video.mp4',
      rawStorageKey: 'uploads/media/raw.mp4',
      thumbnailStorageKey: 'uploads/thumbnails/thumb.webp',
    };
    const result = redactSensitiveData(input) as Record<string, unknown>;
    expect(result.userToken).toBe('[REDACTED]');
    expect(result.apiSecretKey).toBe('[REDACTED]');
    expect(result.keyVersion).toBe(1);
    expect(result.encryptionKeyVersion).toBe(2);
    expect(result.storageKey).toBe('uploads/media/video.mp4');
    expect(result.rawStorageKey).toBe('uploads/media/raw.mp4');
    expect(result.thumbnailStorageKey).toBe('uploads/thumbnails/thumb.webp');
  });

  it('redacts nested objects and arrays', () => {
    const input = {
      user: {
        id: 'u1',
        profile: {
          secret: 'shh',
        },
        credentials: 'vault-string',
      },
      list: [{ token: 'abc' }, { normal: 'def' }],
    };
    const result = redactSensitiveData(input) as any;
    expect(result.user.id).toBe('u1');
    expect(result.user.profile.secret).toBe('[REDACTED]');
    expect(result.user.credentials).toBe('[REDACTED]');
    expect(result.list[0].token).toBe('[REDACTED]');
    expect(result.list[1].normal).toBe('def');
  });

  it('redacts Bearer tokens and URLs with access_token parameters', () => {
    expect(redactSensitiveData('Bearer EAABsbcs838383828')).toBe('Bearer [REDACTED]');
    expect(
      redactSensitiveData('https://graph.facebook.com/v21.0/me?access_token=secret123&fields=id'),
    ).toBe('https://graph.facebook.com/v21.0/me?access_token=[REDACTED]&fields=id');
  });

  it('handles circular references gracefully without throwing', () => {
    const circular: any = { name: 'test' };
    circular.self = circular;
    expect(() => redactSensitiveData(circular)).not.toThrow();
    const result = redactSensitiveData(circular) as any;
    expect(result.name).toBe('test');
    expect(result.self).toBe('[Circular]');
  });
});

describe('@fanpage/logger - AsyncLocalStorage Tracing Context', () => {
  it('propagates trace context across async boundaries', async () => {
    await runWithTraceContext({ traceId: 'trace-123', requestId: 'req-456' }, async () => {
      expect(getTraceContext()).toEqual(
        expect.objectContaining({
          traceId: 'trace-123',
          requestId: 'req-456',
        }),
      );

      await new Promise((resolve) => setTimeout(resolve, 10));

      setTraceContext({ workspaceId: 'ws-789' });
      expect(getTraceContext()?.workspaceId).toBe('ws-789');
    });

    expect(getTraceContext()).toBeUndefined();
  });
});

describe('@fanpage/logger - StructuredLogger', () => {
  it('formats log entries with single-line JSON and includes context', () => {
    const written: { line: string; level: LogLevel }[] = [];
    const logger = new StructuredLogger({
      context: 'TestService',
      minLevel: 'debug',
      destination: (line: string, level: LogLevel) => written.push({ line, level }),
    });

    runWithTraceContext({ requestId: 'req-abc', workspaceId: 'ws-1' }, () => {
      logger.info('Processing post', { postId: 'p123' });
    });

    expect(written.length).toBe(1);
    const item = written[0];
    expect(item).toBeDefined();
    if (!item) throw new Error('Unreachable');
    const parsed = JSON.parse(item.line);
    expect(parsed.level).toBe('info');
    expect(parsed.message).toBe('Processing post');
    expect(parsed.context).toBe('TestService');
    expect(parsed.requestId).toBe('req-abc');
    expect(parsed.workspaceId).toBe('ws-1');
    expect(parsed.postId).toBe('p123');
    expect(parsed.timestamp).toBeDefined();
  });

  it('serializes and redacts Error instances correctly', () => {
    const written: { line: string; level: LogLevel }[] = [];
    const logger = new StructuredLogger({
      minLevel: 'error',
      destination: (line: string, level: LogLevel) => written.push({ line, level }),
    });

    const error = new Error('Database connection failed with token secret123');
    (error as any).code = 'ECONNREFUSED';

    logger.error('Database failure', error);

    expect(written.length).toBe(1);
    const item = written[0];
    expect(item).toBeDefined();
    if (!item) throw new Error('Unreachable');
    const parsed = JSON.parse(item.line);
    expect(parsed.level).toBe('error');
    expect(parsed.message).toBe('Database failure');
    expect(parsed.error).toBeDefined();
    expect(parsed.error.name).toBe('Error');
    expect(parsed.error.code).toBe('ECONNREFUSED');
    expect(parsed.error.stack).toBeDefined();
  });
});

describe('@fanpage/logger - HTTP Middleware', () => {
  it('generates X-Request-Id and propagates downstream', () => {
    const written: string[] = [];
    const logger = new StructuredLogger({
      minLevel: 'debug',
      destination: (line: string) => written.push(line),
    });
    const middleware = createHttpLoggingMiddleware(logger);

    const headers: Record<string, string> = {};
    const req: any = {
      method: 'GET',
      url: '/v1/posts',
      headers: {},
    };
    let finishListener: (() => void) | undefined;
    const res: any = {
      statusCode: 200,
      setHeader: (name: string, value: string) => {
        headers[name.toLowerCase()] = value;
      },
      getHeader: () => undefined,
      on: (event: string, fn: any) => {
        if (event === 'finish') finishListener = fn;
      },
    };

    let calledNext = false;
    middleware(req, res, () => {
      calledNext = true;
      expect(getTraceContext()?.requestId).toBeDefined();
    });

    expect(calledNext).toBe(true);
    expect(headers['x-request-id']).toBeDefined();

    finishListener?.();
    expect(written.length).toBe(1);
    const item = written[0];
    expect(item).toBeDefined();
    if (!item) throw new Error('Unreachable');
    const parsed = JSON.parse(item);
    expect(parsed.level).toBe('info');
    expect(parsed.method).toBe('GET');
    expect(parsed.url).toBe('/v1/posts');
    expect(parsed.statusCode).toBe(200);
  });
});
