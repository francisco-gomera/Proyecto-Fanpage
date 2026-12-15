import { describe, expect, it, vi } from 'vitest';
import { Processors } from './processors';

function setup(status = 'COMMENT_PENDING', revision = 3, overrides: Record<string, any> = {}) {
  const post = {
    id: 'p1',
    status,
    revision,
    message: 'Historia para publicar',
    facebookObjectId: status === 'COMMENT_PENDING' || status === 'COMMENT_FAILED' ? 'video1' : null,
    firstComment: 'Comentario',
    facebookCommentId: null,
    facebookPage: {
      selectionStatus: 'SELECTED',
      accessStatus: 'ACTIVE',
      facebookPageId: 'page_123',
      pageTokenCiphertext: 'cipher',
      pageTokenIv: 'iv',
      pageTokenAuthTag: 'tag',
      encryptionKeyVersion: 1,
    },
    mediaAssetId: 'm1',
    mediaAsset: {
      type: 'IMAGE',
      storageKey: 'workspaces/w1/media/m1/raw.jpg',
    },
    updatedAt: new Date(),
    ...overrides,
  };

  const db = {
    scheduledPost: {
      findUnique: vi.fn().mockResolvedValue(post),
      update: vi.fn().mockResolvedValue(post),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    publicationAttempt: {
      aggregate: vi.fn().mockResolvedValue({ _max: { attemptNumber: 5 } }),
      create: vi.fn().mockResolvedValue({ id: 'a1' }),
      update: vi.fn().mockResolvedValue({}),
    },
    mediaAsset: { findUnique: vi.fn().mockResolvedValue(null) },
    outboxEvent: {
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi
        .fn()
        .mockImplementation(({ create }) => Promise.resolve({ ...create, id: 'outbox-1' })),
    },
    $transaction: vi.fn().mockImplementation((queries) => {
      if (typeof queries === 'function') {
        return queries(db);
      }
      return Promise.all(queries);
    }),
  };

  const publisher = {
    publishPageComment: vi.fn().mockResolvedValue({ commentId: 'comment1' }),
    getPermalink: vi.fn().mockResolvedValue('https://www.facebook.com/video1'),
    publishVideo: vi.fn(),
    publishPhoto: vi
      .fn()
      .mockResolvedValue({ objectId: 'photo1', postId: 'post1', processingRequired: false }),
    reconcilePublishedPost: vi.fn().mockResolvedValue(null),
    getVideoStatus: vi.fn(),
  };

  const queue = { add: vi.fn() };
  const storage = {
    getUrl: vi.fn().mockResolvedValue('https://signed.r2.cloudflarestorage.com/raw.jpg'),
    delete: vi.fn(),
  };

  const worker = new Processors(
    db as never,
    queue as never,
    publisher as never,
    storage as never,
    { decrypt: () => 'synthetic-token' } as never,
  );

  const job = { data: { version: 1, postId: 'p1', revision: 3 } } as never;
  return { worker, db, publisher, queue, job, storage };
}

describe('comment retry processing', () => {
  it('only sends a comment and clears stale failure messages after success', async () => {
    const { worker, db, publisher, job } = setup('COMMENT_PENDING', 3, {
      facebookObjectId: 'video1',
    });
    await worker.comment(job);
    expect(publisher.publishPageComment).toHaveBeenCalledTimes(1);
    expect(publisher.publishVideo).not.toHaveBeenCalled();
    expect(db.scheduledPost.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({
        status: 'COMPLETED',
        facebookCommentId: 'comment1',
        lastErrorCode: null,
        lastErrorMessage: null,
      }),
    });
  });

  it('FASE 21: does not rethrow on AMBIGUOUS_WRITE when publishing comment to prevent duplicate comments', async () => {
    const { worker, db, publisher, job } = setup('COMMENT_PENDING', 3, {
      facebookObjectId: 'video1',
    });
    publisher.publishPageComment.mockRejectedValue(
      Object.assign(new Error('Network cut while creating comment'), {
        code: 'AMBIGUOUS_WRITE',
        category: 'AMBIGUOUS_WRITE',
      }),
    );

    await expect(worker.comment(job)).resolves.not.toThrow();

    expect(db.scheduledPost.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({
        status: 'COMMENT_FAILED',
        lastErrorCode: 'COMMENT_AMBIGUOUS_WRITE',
      }),
    });
    expect(db.publicationAttempt.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: expect.objectContaining({
        status: 'FAILED',
        errorCode: 'COMMENT_AMBIGUOUS_WRITE',
      }),
    });
  });

  it.each(['COMPLETED', 'CANCELLED', 'PROCESSING_MEDIA'])(
    'does not comment on a %s job',
    async (status) => {
      const { worker, publisher, job } = setup(status);
      await worker.comment(job);
      expect(publisher.publishPageComment).not.toHaveBeenCalled();
    },
  );

  it('ignores a stale job from before the manual retry or auto-heal', async () => {
    const { worker, publisher, job } = setup('COMMENT_PENDING', 4);
    await worker.comment(job);
    expect(publisher.publishPageComment).not.toHaveBeenCalled();
  });

  it.each(['COMPLETED', 'COMMENT_PENDING', 'COMMENT_FAILED', 'PROCESSING_MEDIA'])(
    'does not restart publication for %s',
    async (status) => {
      const { worker, queue, publisher, job } = setup(status);
      await worker.publish(job);
      expect(queue.add).not.toHaveBeenCalled();
      expect(publisher.publishPhoto).not.toHaveBeenCalled();
    },
  );
});

describe('ambiguous write handling and reconciliation (P0.5 & P0.6)', () => {
  it('transitions to PUBLISH_UNKNOWN and avoids duplicate publication when POST returns AMBIGUOUS_WRITE', async () => {
    const { worker, db, publisher, queue, job } = setup('QUEUED', 3);
    publisher.publishPhoto.mockRejectedValue(
      Object.assign(new Error('Network disconnected mid-request'), {
        code: 'AMBIGUOUS_WRITE',
        category: 'AMBIGUOUS_WRITE',
      }),
    );

    await worker.publish(job);

    expect(db.scheduledPost.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({
        status: 'PUBLISH_UNKNOWN',
        lastErrorCode: 'AMBIGUOUS_WRITE',
      }),
    });
    // Crucial: BullMQ queue must NOT have been scheduled for an immediate blind retry
    expect(queue.add).not.toHaveBeenCalledWith(
      'publish-media',
      expect.anything(),
      expect.anything(),
    );
  });

  it('reconciles PUBLISH_UNKNOWN post when Meta confirms the post was created', async () => {
    const { worker, db, publisher } = setup('PUBLISH_UNKNOWN', 3);
    publisher.reconcilePublishedPost.mockResolvedValue({
      objectId: 'fb_found_id',
      postId: 'fb_found_post',
      processingRequired: false,
    });

    await worker.reconcilePost('p1', 3);

    expect(publisher.reconcilePublishedPost).toHaveBeenCalledTimes(1);
    expect(db.scheduledPost.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({
        status: 'PUBLISHED',
        facebookObjectId: 'fb_found_id',
        facebookPostId: 'fb_found_post',
      }),
    });
    // Persists first comment via transactional outbox after reconciled success
    expect(db.outboxEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { dedupeKey: 'post-comment:p1:rev:3' },
      }),
    );
  });

  it('confirms failure to PUBLISH_FAILED when post is not found after reconciliation window has elapsed', async () => {
    // 11 minutes ago (> 10 minutes window)
    const elevenMinutesAgo = new Date(Date.now() - 660000);
    const { worker, db, publisher, queue } = setup('PUBLISH_UNKNOWN', 3, {
      updatedAt: elevenMinutesAgo,
    });
    publisher.reconcilePublishedPost.mockResolvedValue(null);

    await worker.reconcilePost('p1', 3);

    expect(publisher.reconcilePublishedPost).toHaveBeenCalledTimes(1);
    expect(db.scheduledPost.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({
        status: 'PUBLISH_FAILED',
        lastErrorCode: 'META_RECONCILIATION_NOT_FOUND',
      }),
    });
    expect(queue.add).not.toHaveBeenCalled();
  });
});

describe('Media publication gating and retry classification (Phase 5 & 10)', () => {
  it('skips publication and updates post to WAITING_MEDIA without throwing when media is PROCESSING or UPLOADED', async () => {
    const { worker, db, publisher, queue, job } = setup('QUEUED', 3, {
      mediaAsset: {
        type: 'VIDEO',
        status: 'PROCESSING',
        storageKey: 'raw.mp4',
      },
    });

    await expect(worker.publish(job)).resolves.not.toThrow();

    // Must update status to WAITING_MEDIA
    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'p1',
        revision: 3,
        status: { in: ['SCHEDULED', 'QUEUED', 'PUBLISH_FAILED'] },
      }),
      data: expect.objectContaining({
        status: 'WAITING_MEDIA',
      }),
    });

    // Must NOT call Meta publisher or create PublicationAttempt
    expect(publisher.publishPhoto).not.toHaveBeenCalled();
    expect(publisher.publishVideo).not.toHaveBeenCalled();
    expect(db.publicationAttempt.create).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('marks post as PUBLISH_FAILED without throwing when media is FAILED', async () => {
    const { worker, db, publisher, job } = setup('QUEUED', 3, {
      mediaAsset: {
        type: 'VIDEO',
        status: 'FAILED',
        storageKey: 'raw.mp4',
      },
    });

    await expect(worker.publish(job)).resolves.not.toThrow();

    // Must mark post as PUBLISH_FAILED
    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'p1',
        revision: 3,
        status: { in: ['SCHEDULED', 'QUEUED', 'WAITING_MEDIA', 'PUBLISH_FAILED'] },
      }),
      data: expect.objectContaining({
        status: 'PUBLISH_FAILED',
        lastErrorCode: 'MEDIA_PROCESSING_FAILED',
      }),
    });

    // Must NOT call Meta or create PublicationAttempt
    expect(publisher.publishPhoto).not.toHaveBeenCalled();
    expect(publisher.publishVideo).not.toHaveBeenCalled();
    expect(db.publicationAttempt.create).not.toHaveBeenCalled();
  });

  it('does not re-throw non-retryable Meta errors to BullMQ', async () => {
    const { worker, publisher, job } = setup('QUEUED', 3, {
      mediaAsset: {
        type: 'IMAGE',
        status: 'VALIDATED',
        storageKey: 'raw.jpg',
      },
    });

    // Simulate non-retryable Meta validation error
    publisher.publishPhoto.mockRejectedValue(
      Object.assign(new Error('Invalid image aspect ratio'), { retryable: false }),
    );

    // Must resolve cleanly without throwing to BullMQ
    await expect(worker.publish(job)).resolves.not.toThrow();
  });

  it('re-throws retryable rate-limit or transient Meta errors to BullMQ', async () => {
    const { worker, publisher, job } = setup('QUEUED', 3, {
      mediaAsset: {
        type: 'IMAGE',
        status: 'VALIDATED',
        storageKey: 'raw.jpg',
      },
    });

    // Simulate retryable rate limit error
    publisher.publishPhoto.mockRejectedValue(
      Object.assign(new Error('Rate limit reached'), { retryable: true, category: 'RATE_LIMIT' }),
    );

    // Must re-throw to trigger BullMQ backoff retry
    await expect(worker.publish(job)).rejects.toThrow('Rate limit reached');
  });
});

describe('AI Reels publishing, quota deferral, session recovery, and comments (Fase 7, 9, 10, 12)', () => {
  it('routes IMAGE to publishPhoto, traditional VIDEO to publishVideo, and isAiGenerated VIDEO to publishReel', async () => {
    // 1. Traditional VIDEO (isAiGenerated=false)
    const trad = setup('QUEUED', 3, {
      isAiGenerated: false,
      mediaAsset: {
        type: 'VIDEO',
        status: 'VALIDATED',
        storageKey: 'video.mp4',
      },
    });
    (trad.publisher as any).publishVideo.mockResolvedValue({
      objectId: 'vid_trad_1',
      processingRequired: true,
    });
    (trad.publisher as any).publishReel = vi.fn();

    await trad.worker.publish(trad.job);
    expect(trad.publisher.publishVideo).toHaveBeenCalledTimes(1);
    expect((trad.publisher as any).publishReel).not.toHaveBeenCalled();

    // 2. AI Reel VIDEO (isAiGenerated=true)
    const ai = setup('QUEUED', 3, {
      isAiGenerated: true,
      mediaAsset: {
        type: 'VIDEO',
        status: 'VALIDATED',
        storageKey: 'reel.mp4',
        width: 1080,
        height: 1920,
        durationMs: 20_000,
        fps: 30,
      },
    });
    (ai.publisher as any).publishReel = vi.fn().mockResolvedValue({
      objectId: 'reel_1',
      processingRequired: true,
    });

    await ai.worker.publish(ai.job);
    expect((ai.publisher as any).publishReel).toHaveBeenCalledWith(
      expect.objectContaining({
        pageId: 'page_123',
        message: 'Historia para publicar',
        isAiGenerated: true,
      }),
    );
    expect(ai.publisher.publishVideo).not.toHaveBeenCalled();
    expect(ai.db.scheduledPost.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: expect.objectContaining({
          facebookObjectId: 'reel_1',
          status: 'PROCESSING_MEDIA',
        }),
      }),
    );
  });

  it('marks PUBLISH_FAILED without falling back to publishVideo when Reel media is invalid or feature flag is off', async () => {
    const invalid = setup('QUEUED', 3, {
      isAiGenerated: true,
      mediaAsset: {
        type: 'VIDEO',
        status: 'VALIDATED',
        storageKey: 'landscape.mp4',
        width: 1920,
        height: 1080,
        durationMs: 20_000,
        fps: 30,
      },
    });
    (invalid.publisher as any).publishReel = vi.fn();

    await invalid.worker.publish(invalid.job);
    expect(invalid.publisher.publishVideo).not.toHaveBeenCalled();
    expect((invalid.publisher as any).publishReel).not.toHaveBeenCalled();
    expect(invalid.db.scheduledPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'PUBLISH_FAILED',
          lastErrorCode: 'REEL_INVALID_ASPECT_RATIO',
        }),
      }),
    );

    vi.stubEnv('META_AI_REELS_ENABLED', 'false');
    const disabled = setup('QUEUED', 3, {
      isAiGenerated: true,
      mediaAsset: {
        type: 'VIDEO',
        status: 'VALIDATED',
        storageKey: 'reel.mp4',
        width: 1080,
        height: 1920,
        durationMs: 20_000,
        fps: 30,
      },
    });
    (disabled.publisher as any).publishReel = vi.fn();
    await disabled.worker.publish(disabled.job);
    expect(disabled.publisher.publishVideo).not.toHaveBeenCalled();
    expect(disabled.db.scheduledPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'PUBLISH_FAILED',
          lastErrorCode: 'AI_REELS_DISABLED',
        }),
      }),
    );
    vi.unstubAllEnvs();
  });

  it('defers publication to SCHEDULED when 30 Reels 24h quota is exhausted in worker', async () => {
    const setupObj = setup('QUEUED', 3, {
      isAiGenerated: true,
      mediaAsset: {
        type: 'VIDEO',
        status: 'VALIDATED',
        storageKey: 'reel.mp4',
        width: 1080,
        height: 1920,
        durationMs: 20_000,
        fps: 30,
      },
    });
    (setupObj.publisher as any).publishReel = vi.fn();
    const now = Date.now();
    (setupObj.db.scheduledPost as any).findMany = vi.fn().mockResolvedValue(
      Array.from({ length: 30 }, (_, idx) => ({
        publishedAt: new Date(now - (30 - idx) * 60_000),
        lastProgressAt: null,
        createdAt: new Date(now),
      })),
    );

    await setupObj.worker.publish(setupObj.job);

    expect((setupObj.publisher as any).publishReel).not.toHaveBeenCalled();
    expect(setupObj.db.scheduledPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'SCHEDULED',
          revision: 4,
          lastErrorCode: 'REEL_QUOTA_DEFERRED',
        }),
      }),
    );
    expect(setupObj.db.outboxEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { dedupeKey: 'post-publish:p1:rev:4' },
      }),
    );
  });

  it('does not re-run FINISH blindly when interrupted at metaUploadPhase=FINISH, and passes persistedVideoId on reconciliation', async () => {
    const interrupted = setup('QUEUED', 3, {
      isAiGenerated: true,
      metaUploadVideoId: 'reel_stuck',
      metaUploadPhase: 'FINISH',
      mediaAsset: {
        type: 'VIDEO',
        status: 'VALIDATED',
        storageKey: 'reel.mp4',
        width: 1080,
        height: 1920,
        durationMs: 20_000,
        fps: 30,
      },
    });
    (interrupted.publisher as any).publishReel = vi.fn();

    await interrupted.worker.publish(interrupted.job);

    expect((interrupted.publisher as any).publishReel).not.toHaveBeenCalled();
    expect(interrupted.db.scheduledPost.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: expect.objectContaining({ status: 'PUBLISH_UNKNOWN' }),
      }),
    );

    const rec = setup('PUBLISH_UNKNOWN', 3, {
      isAiGenerated: true,
      metaUploadVideoId: 'reel_stuck',
      mediaAsset: {
        type: 'VIDEO',
        status: 'VALIDATED',
        storageKey: 'reel.mp4',
      },
    });
    rec.publisher.reconcilePublishedPost.mockResolvedValue({
      objectId: 'reel_stuck',
      processingRequired: false,
    });
    (rec.publisher as any).getReelIdentifiers = vi.fn().mockResolvedValue({
      permalink: 'https://www.facebook.com/reel/reel_stuck',
      postId: 'post_real_123',
    });

    await rec.worker.reconcilePost('p1', 3);
    expect(rec.publisher.reconcilePublishedPost).toHaveBeenCalledWith(
      expect.objectContaining({
        isAiGenerated: true,
        persistedVideoId: 'reel_stuck',
      }),
    );
    expect(rec.db.scheduledPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: expect.objectContaining({
          facebookPermalink: 'https://www.facebook.com/reel/reel_stuck',
          facebookPostId: 'post_real_123',
        }),
      }),
    );
  });

  it('publishes first comment on Reel and falls back to facebookPostId if video_id comment is rejected', async () => {
    const { worker, db, publisher, job } = setup('COMMENT_PENDING', 3, {
      isAiGenerated: true,
      facebookObjectId: 'reel_vid_1',
      facebookPostId: 'page_post_1',
    });

    publisher.publishPageComment
      .mockRejectedValueOnce(
        Object.assign(new Error('Unsupported edge'), { code: '100', category: 'VALIDATION' }),
      )
      .mockResolvedValueOnce({ commentId: 'reel_comment_1' });

    await worker.comment(job);

    expect(publisher.publishPageComment).toHaveBeenNthCalledWith(1, {
      objectId: 'reel_vid_1',
      token: 'synthetic-token',
      message: 'Comentario',
    });
    expect(publisher.publishPageComment).toHaveBeenNthCalledWith(2, {
      objectId: 'page_post_1',
      token: 'synthetic-token',
      message: 'Comentario',
    });
    expect(db.scheduledPost.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: expect.objectContaining({
          status: 'COMPLETED',
          facebookCommentId: 'reel_comment_1',
        }),
      }),
    );
  });

  it('persists numeric facebookPostId prefixed with {facebookPageId}_ when checkVideo completes for Reels and traditional videos', async () => {
    const reelSetup = setup('PROCESSING_MEDIA', 1, {
      isAiGenerated: true,
      facebookObjectId: '1539573381383830',
      facebookPage: {
        selectionStatus: 'SELECTED',
        accessStatus: 'ACTIVE',
        facebookPageId: '1420558237818608',
        pageTokenCiphertext: 'cipher',
        pageTokenIv: 'iv',
        pageTokenAuthTag: 'tag',
        encryptionKeyVersion: 1,
      },
      mediaAsset: { type: 'VIDEO', status: 'VALIDATED', storageKey: 'reel.mp4' },
    });
    (reelSetup.publisher as any).getVideoStatus = vi.fn().mockResolvedValue('READY');
    (reelSetup.publisher as any).getReelIdentifiers = vi.fn().mockResolvedValue({
      permalink: 'https://www.facebook.com/reel/1539573381383830/',
      postId: '122113320399561795',
    });

    await reelSetup.worker.checkVideo({
      data: { version: 1, postId: 'p1', revision: 1, round: 1 },
    } as any);

    expect(reelSetup.db.scheduledPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: expect.objectContaining({
          facebookPostId: '1420558237818608_122113320399561795',
        }),
      }),
    );

    const tradSetup = setup('PROCESSING_MEDIA', 1, {
      isAiGenerated: false,
      facebookObjectId: '1447996107436601',
      facebookPage: {
        selectionStatus: 'SELECTED',
        accessStatus: 'ACTIVE',
        facebookPageId: '1295402930325989',
        pageTokenCiphertext: 'cipher',
        pageTokenIv: 'iv',
        pageTokenAuthTag: 'tag',
        encryptionKeyVersion: 1,
      },
      mediaAsset: { type: 'VIDEO', status: 'VALIDATED', storageKey: 'vid.mp4' },
    });
    (tradSetup.publisher as any).getVideoStatus = vi.fn().mockResolvedValue('READY');
    (tradSetup.publisher as any).getVideoIdentifiers = vi.fn().mockResolvedValue({
      permalink: 'https://www.facebook.com/reel/1447996107436601/',
      postId: '122199887766554433',
    });

    await tradSetup.worker.checkVideo({
      data: { version: 1, postId: 'p1', revision: 1, round: 1 },
    } as any);

    expect(tradSetup.db.scheduledPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: expect.objectContaining({
          facebookPostId: '1295402930325989_122199887766554433',
        }),
      }),
    );
  });
});
