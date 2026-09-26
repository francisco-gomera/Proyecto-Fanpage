import 'reflect-metadata';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthGuard } from './auth.guard';
import { PrismaService } from './prisma.service';
import { PostsController } from '../posts/posts.controller';
import { PostsService } from '../posts/posts.service';
import { SchedulingService } from '../scheduling/scheduling.service';
import { MediaController } from '../media/media.controller';
import { MediaService } from '../media/media.service';
import { FacebookConnectionController } from '../facebook-pages/facebook-pages.controller';
import { FacebookPagesService } from '../facebook-pages/facebook-pages.service';
import { OBJECT_STORAGE } from '../storage/object-storage.port';

const database = {
  session: {
    findFirst: vi.fn().mockResolvedValue({
      userId: 'test-user',
      user: { memberships: [{ workspaceId: 'test-workspace' }] },
    }),
  },
  facebookPage: {
    findMany: vi
      .fn()
      .mockImplementation(({ where }) =>
        Promise.resolve(where.id.in.map((id: string) => ({ id }))),
      ),
  },
  mediaAsset: { findFirst: vi.fn().mockResolvedValue({ id: 'test-media' }) },
  scheduledPost: {
    findMany: vi.fn().mockImplementation(({ where }) => {
      if (where?.id?.in) {
        return Promise.resolve(where.id.in.map((id: string) => ({ id, revision: 1 })));
      }
      return Promise.resolve([]);
    }),
    create: vi.fn().mockImplementation(({ data }) =>
      Promise.resolve({
        ...data,
        id: `post-${data.facebookPageId}`,
        revision: 1,
      }),
    ),
    createMany: vi.fn().mockResolvedValue({ count: 2 }),
  },
  auditEvent: {
    create: vi.fn().mockResolvedValue({ id: 'audit' }),
    createMany: vi.fn().mockResolvedValue({ count: 2 }),
  },
  outboxEvent: {
    findUnique: vi.fn().mockResolvedValue(null),
    create: vi.fn().mockImplementation(({ data }) => Promise.resolve({ ...data, id: 'outbox-1' })),
    upsert: vi
      .fn()
      .mockImplementation(({ create }) => Promise.resolve({ ...create, id: 'outbox-1' })),
    createMany: vi.fn().mockResolvedValue({ count: 2 }),
  },
  $queryRaw: vi
    .fn()
    .mockResolvedValue([{ id: 'test-media', workspaceId: 'test-workspace', status: 'VALIDATED' }]),
  $transaction: vi.fn().mockImplementation((operations) => {
    if (typeof operations === 'function') {
      return operations(database);
    }
    return Promise.all(operations);
  }),
};
const media = { get: vi.fn().mockResolvedValue({ id: 'test-media', type: 'IMAGE' }) };
const pages = { disconnect: vi.fn().mockResolvedValue({ ok: true }) };
const scheduling = { enqueue: vi.fn().mockResolvedValue(undefined) };

// Exercise Nest's actual constructor injection and routing with the same
// esbuild-based transformation used by tsx dev. No real account, DB or S3 writes.
@Module({
  controllers: [PostsController, MediaController, FacebookConnectionController],
  providers: [
    AuthGuard,
    PostsService,
    { provide: PrismaService, useValue: database },
    { provide: SchedulingService, useValue: scheduling },
    { provide: OBJECT_STORAGE, useValue: {} },
    { provide: MediaService, useValue: media },
    { provide: FacebookPagesService, useValue: pages },
  ],
})
class ControllerTestModule {}

describe('controller dependency injection over HTTP', () => {
  let app: INestApplication;
  let baseUrl: string;
  const headers = { cookie: 'session=synthetic-test-session' };

  beforeAll(async () => {
    app = await NestFactory.create(ControllerTestModule, { logger: false });
    app.setGlobalPrefix('v1');
    app.use(cookieParser());
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  }, 30000);
  beforeEach(() => vi.clearAllMocks());
  afterAll(async () => app?.close());

  it('returns an empty calendar/history list without an object storage provider', async () => {
    const response = await fetch(`${baseUrl}/v1/posts?limit=100`, { headers });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [], nextCursor: null });
    expect(database.scheduledPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workspaceId: 'test-workspace' }),
        take: 101,
      }),
    );
  });

  it('continues to reject unauthenticated requests before querying posts', async () => {
    const response = await fetch(`${baseUrl}/v1/posts?limit=100`);
    expect(response.status).toBe(401);
    expect(database.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it('creates one queued post per selected Page while reusing the media asset', async () => {
    const response = await fetch(`${baseUrl}/v1/posts/batch`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        facebookPageIds: ['page-1', 'page-2'],
        mediaAssetId: 'test-media',
        message: 'Una historia',
        firstComment: '',
        scheduledFor: null,
        timezone: 'America/La_Paz',
        publishNow: true,
      }),
    });
    expect(response.status).toBe(201);
    expect((await response.json()).count).toBe(2);
    expect(database.scheduledPost.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({
            facebookPageId: 'page-1',
            mediaAssetId: 'test-media',
            status: 'QUEUED',
          }),
          expect.objectContaining({
            facebookPageId: 'page-2',
            mediaAssetId: 'test-media',
            status: 'QUEUED',
          }),
        ]),
      }),
    );
    expect(database.auditEvent.createMany).toHaveBeenCalledTimes(1);
    expect(database.outboxEvent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({
            payload: expect.objectContaining({
              revision: 1,
            }),
          }),
        ]),
      }),
    );
  });

  it('injects the media service and forwards workspace ownership', async () => {
    const response = await fetch(`${baseUrl}/v1/media/test-media`, { headers });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: 'test-media', type: 'IMAGE' });
    expect(media.get).toHaveBeenCalledWith('test-workspace', 'test-media');
  });

  it('injects the connection service without disconnecting any real account', async () => {
    const response = await fetch(`${baseUrl}/v1/facebook/connection`, {
      method: 'DELETE',
      headers,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(pages.disconnect).toHaveBeenCalledWith('test-user', 'test-workspace');
  });
});
