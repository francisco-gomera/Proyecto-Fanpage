import 'reflect-metadata';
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
  app.enableCors({ origin: env.WEB_URL, credentials: true, methods: ['GET','POST','PATCH','DELETE'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(4000, '0.0.0.0');
}
void bootstrap();
