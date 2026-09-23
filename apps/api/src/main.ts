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
import { parseServerEnv } from '@fanpage/config';
import { AppModule } from './app.module';

async function bootstrap() {
  const env = parseServerEnv(process.env);
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'] });
  app.setGlobalPrefix('v1');
  app.use(helmet());
  app.use(cookieParser());
  app.use(
    (
      request: { method: string; headers: Record<string, string | undefined>; path: string },
      response: { status: (code: number) => { json: (body: unknown) => void } },
      next: () => void,
    ) => {
      if (
        !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
        request.path !== '/v1/auth/meta/data-deletion'
      ) {
        const origin = request.headers.origin;
        if (origin && origin !== env.WEB_URL)
          return response.status(403).json({ message: 'Origin not allowed' });
      }
      next();
    },
  );
  app.enableCors({
    origin: env.WEB_URL,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  await app.listen(4000, '0.0.0.0');
}
void bootstrap();
