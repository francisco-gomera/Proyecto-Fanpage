import { describe, expect, it, vi } from 'vitest';
import { jobIds } from '@fanpage/contracts';
import { Processors } from './processors';

describe('auto-healing and failed job recovery (P0.4)', () => {
  it('detects failed job, atomically increments revision to generate unique execution ID, and worker executes new revision while discarding stale job', async () => {
    // 1. Initial failed post state at revision 1
    let currentPost = {
      id: 'post_auto_1',
      workspaceId: 'w1',
      status: 'PUBLISH_FAILED',
      revision: 1,
      message: 'Post recuperado automáticamente',
      facebookObjectId: null,
      facebookPostId: null,
      firstComment: null,
      facebookCommentId: null,
      lastErrorCode: 'ECONNRESET',
      facebookPage: {
        selectionStatus: 'SELECTED',
        accessStatus: 'ACTIVE',
        facebookPageId: 'page_123',
        pageTokenCiphertext: 'cipher',
        pageTokenIv: 'iv',
        pageTokenAuthTag: 'tag',
        encryptionKeyVersion: 1,
      },
      mediaAsset: {
        type: 'IMAGE',
        storageKey: 'workspaces/w1/media/m1/raw.jpg',
      },
      mediaAssetId: 'm1',
      updatedAt: new Date(),
    };

    const redisQueueMock: Record<string, any> = {
      // Simulate failed job remaining in Redis from previous execution
      [jobIds.publish('post_auto_1', 1)]: {
        id: jobIds.publish('post_auto_1', 1),
        remove: vi.fn().mockResolvedValue(undefined),
      },
    };

    const db = {
      scheduledPost: {
        findMany: vi.fn().mockImplementation(({ where }) => {
          if (
            where.status === 'PUBLISH_FAILED' &&
            where.lastErrorCode?.in?.includes('ECONNRESET')
          ) {
            return [currentPost];
          }
          return [];
        }),
        updateMany: vi.fn().mockImplementation(({ where, data }) => {
          if (where.id === currentPost.id && where.revision === currentPost.revision) {
            currentPost = {
              ...currentPost,
              ...data,
              revision: currentPost.revision + (data.revision?.increment ?? 0),
            };
            return { count: 1 };
          }
          return { count: 0 };
        }),
        findUnique: vi.fn().mockImplementation(() => Promise.resolve(currentPost)),
        update: vi.fn().mockImplementation(({ data }) => {
          currentPost = { ...currentPost, ...data };
          return Promise.resolve(currentPost);
        }),
      },
      publicationAttempt: {
        aggregate: vi.fn().mockResolvedValue({ _max: { attemptNumber: 1 } }),
        create: vi.fn().mockResolvedValue({ id: 'att_recovery_1' }),
        update: vi.fn().mockResolvedValue({}),
      },
      mediaAsset: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn().mockImplementation((queries) => Promise.all(queries)),
    };

    const queue = {
      getJob: vi
        .fn()
        .mockImplementation((id: string) => Promise.resolve(redisQueueMock[id] ?? null)),
      add: vi.fn().mockImplementation((name, data, opts) => {
        redisQueueMock[opts.jobId] = { id: opts.jobId, data };
        return Promise.resolve({ id: opts.jobId });
      }),
    };

    const publisher = {
      publishPhoto: vi.fn().mockResolvedValue({
        objectId: 'fb_recovered_photo',
        postId: 'fb_recovered_post',
        processingRequired: false,
      }),
      publishVideo: vi.fn(),
      publishPageComment: vi.fn(),
      getPermalink: vi.fn().mockResolvedValue('https://fb.com/permalink'),
      getVideoStatus: vi.fn(),
      reconcilePublishedPost: vi.fn().mockResolvedValue(null),
    };

    const storage = {
      getUrl: vi.fn().mockResolvedValue('https://r2/img.jpg'),
      delete: vi.fn(),
    };

    const worker = new Processors(
      db as never,
      queue as never,
      publisher as never,
      storage as never,
      { decrypt: () => 'valid-token' } as never,
    );

    // 2. SIMULATE MAINTENANCE RECOVERY
    // Maintenance queries transient failures in PUBLISH_FAILED
    const transientFailed = await db.scheduledPost.findMany({
      where: {
        status: 'PUBLISH_FAILED',
        lastErrorCode: { in: ['ECONNRESET', '500', '429'] },
      },
    });

    expect(transientFailed).toHaveLength(1);
    const postToRecover = transientFailed[0];

    // Atomic increment
    const updated = await db.scheduledPost.updateMany({
      where: { id: postToRecover.id, revision: postToRecover.revision, status: 'PUBLISH_FAILED' },
      data: { status: 'QUEUED', revision: { increment: 1 } },
    });
    expect(updated.count).toBe(1);
    expect(currentPost.revision).toBe(2);

    // Clean old job and enqueue new job with new revision
    const oldJob = await queue.getJob(jobIds.publish(postToRecover.id, postToRecover.revision));
    if (oldJob) await oldJob.remove();

    await queue.add(
      'publish-media',
      { version: 1, postId: postToRecover.id, revision: currentPost.revision },
      {
        jobId: jobIds.publish(postToRecover.id, currentPost.revision),
        priority: 1,
        attempts: 3,
        removeOnFail: { age: 86400, count: 1000 },
      },
    );

    // Verify custom job ID uses dashes and has the new revision
    expect(jobIds.publish('post_auto_1', 2)).toBe('publish-post_auto_1-2');
    expect(queue.add).toHaveBeenCalledWith(
      'publish-media',
      { version: 1, postId: 'post_auto_1', revision: 2 },
      expect.objectContaining({ jobId: 'publish-post_auto_1-2' }),
    );

    // 3. WORKER RECEIVES STALE JOB WITH OLD REVISION 1 -> MUST DISCARD
    const staleJob = { data: { version: 1, postId: 'post_auto_1', revision: 1 } } as any;
    await worker.publish(staleJob);
    expect(publisher.publishPhoto).not.toHaveBeenCalled();

    // 4. WORKER RECEIVES NEW REVISION 2 -> MUST EXECUTE SUCCESSFULLY
    const newJob = { data: { version: 1, postId: 'post_auto_1', revision: 2 } } as any;
    await worker.publish(newJob);

    expect(publisher.publishPhoto).toHaveBeenCalledTimes(1);
    expect(currentPost.status).toBe('COMPLETED');
    expect(currentPost.facebookObjectId).toBe('fb_recovered_photo');
  });
});
