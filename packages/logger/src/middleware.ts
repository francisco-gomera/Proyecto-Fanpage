function sanitizeUrl(rawUrl: string): string {
  if (!rawUrl.includes('?')) return rawUrl;
  return rawUrl.replace(
    /([?&](?:code|state|access_token|token|client_secret|appsecret_proof|signed_request)=)[^&]+/gi,
    '$1[REDACTED]',
  );
}

import crypto from 'node:crypto';
import { runWithTraceContext } from './context.js';
import { StructuredLogger } from './logger.js';

export interface HttpRequestLike {
  method: string;
  url?: string;
  originalUrl?: string;
  path?: string;
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
  user?: { id?: string; workspaceId?: string };
  workspaceId?: string;
  [key: string]: unknown;
}

export interface HttpResponseLike {
  statusCode: number;
  setHeader: (name: string, value: string) => void;
  getHeader: (name: string) => string | string[] | number | undefined;
  on: (event: string, listener: (...args: any[]) => void) => void;
  [key: string]: unknown;
}

export function createHttpLoggingMiddleware(appLogger: StructuredLogger) {
  const httpLogger = appLogger.child({ context: 'HTTP' });

  return (req: HttpRequestLike, res: HttpResponseLike, next: () => void) => {
    const rawReqId = req.headers['x-request-id'] || req.headers['x-correlation-id'];
    const requestId = (Array.isArray(rawReqId) ? rawReqId[0] : rawReqId) || crypto.randomUUID();

    const rawTraceParent = req.headers['traceparent'];
    let traceId: string | undefined;
    if (typeof rawTraceParent === 'string' && rawTraceParent.startsWith('00-')) {
      const parts = rawTraceParent.split('-');
      if (parts[1]) traceId = parts[1];
    }
    if (!traceId) {
      traceId = requestId;
    }

    res.setHeader('x-request-id', requestId);

    const startTime = Date.now();
    const rawUrl = req.originalUrl || req.url || req.path || '/';
    const url = sanitizeUrl(rawUrl);
    const isQuietPath = url.includes('/health/live') || url.includes('/health/liveness');

    runWithTraceContext({ requestId, traceId }, () => {
      res.on('finish', () => {
        const durationMs = Date.now() - startTime;
        const statusCode = res.statusCode || 200;
        const ip = req.ip || req.socket?.remoteAddress;
        const rawUserAgent = req.headers['user-agent'];
        const userAgent = Array.isArray(rawUserAgent) ? rawUserAgent[0] : rawUserAgent;
        const contentLength = res.getHeader('content-length');

        const meta: Record<string, unknown> = {
          method: req.method,
          url,
          statusCode,
          durationMs,
          ...(ip !== undefined ? { ip } : {}),
          ...(userAgent !== undefined ? { userAgent } : {}),
          ...(contentLength !== undefined ? { contentLength: Number(contentLength) } : {}),
        };

        if (isQuietPath) {
          httpLogger.debug(`${req.method} ${url} ${statusCode} -`, meta);
        } else if (statusCode >= 500) {
          httpLogger.error(`${req.method} ${url} ${statusCode} -`, undefined, meta);
        } else if (statusCode >= 400) {
          httpLogger.warn(`${req.method} ${url} ${statusCode} -`, meta);
        } else {
          httpLogger.info(`${req.method} ${url} ${statusCode} -`, meta);
        }
      });

      next();
    });
  };
}
