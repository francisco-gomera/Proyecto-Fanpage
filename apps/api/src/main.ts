import { Agent, setGlobalDispatcher } from 'undici';
setGlobalDispatcher(
  new Agent({
    keepAliveTimeout: 15000,
    keepAliveMaxTimeout: 30000,
    connections: 50,
  }),
);
import 'reflect-metadata';
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { getAllowedOrigins, parseServerEnv } from '@fanpage/config';
import { StructuredLogger, createHttpLoggingMiddleware } from '@fanpage/logger';
import { AppModule } from './app.module';

async function bootstrap() {
  const env = parseServerEnv(process.env);
  const allowedOrigins = getAllowedOrigins(env);
  const logger = new StructuredLogger({ context: 'API' });
  const app = await NestFactory.create(AppModule, { logger });

  // 1. Trusted proxy configuration for reverse proxies (Nginx, Traefik, Cloudflare, ALB)
  const expressApp = app.getHttpAdapter().getInstance();
  expressApp.set('trust proxy', 1);

  app.setGlobalPrefix('v1');

  // 1.5. Request tracing, correlation ID injection and structured HTTP access logging
  app.use(createHttpLoggingMiddleware(logger));

  // 2. Strict HTTP security headers (Helmet / CSP / HSTS / Frameguard)
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'https:', 'blob:'],
          mediaSrc: ["'self'", 'https:', 'blob:'],
          connectSrc: ["'self'", ...allowedOrigins, 'https://graph.facebook.com'],
          frameAncestors: ["'none'"],
        },
      },
      hsts: {
        maxAge: 31536000,
        includeSubDomains: true,
        preload: true,
      },
      frameguard: { action: 'deny' },
      noSniff: true,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
  );

  app.use(cookieParser());

  // 3. Strict CSRF & Origin Validation Middleware
  app.use(
    (
      request: { method: string; headers: Record<string, string | undefined>; path: string },
      response: { status: (code: number) => { json: (body: unknown) => void } },
      next: () => void,
    ) => {
      // Safe idempotent HTTP methods do not mutate state
      if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        return next();
      }

      // Allow Meta webhook callbacks (e.g. data deletion request signed by Meta)
      if (request.path === '/v1/auth/meta/data-deletion') {
        return next();
      }

      const origin = request.headers.origin;
      const referer = request.headers.referer;

      if (origin) {
        if (!allowedOrigins.includes(origin)) {
          return response.status(403).json({ message: 'CSRF violation: origin forbidden' });
        }
        return next();
      }

      if (referer) {
        try {
          const refererOrigin = new URL(referer).origin;
          if (!allowedOrigins.includes(refererOrigin)) {
            return response.status(403).json({ message: 'CSRF violation: referer forbidden' });
          }
          return next();
        } catch {
          return response.status(403).json({ message: 'CSRF violation: invalid referer' });
        }
      }

      // If both Origin and Referer are omitted, accept explicit anti-CSRF request header
      const antiCsrf = request.headers['x-requested-with'] || request.headers['x-csrf-token'];
      if (antiCsrf) {
        return next();
      }

      return response
        .status(403)
        .json({ message: 'CSRF violation: missing origin or anti-csrf token' });
    },
  );

  // 4. Strict CORS policy supporting multiple allowed origins
  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  });

  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );

  app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port, '0.0.0.0');
}
void bootstrap();
