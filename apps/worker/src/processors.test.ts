import { describe, expect, it, vi } from 'vitest';
import { Processors } from './processors';

function setup(status = 'COMMENT_PENDING', revision = 3) {
  const post = {
    id: 'p1',
    status,
    revision,
    facebookObjectId: 'video1',
    firstComment: 'Comentario',
    facebookCommentId: null,
    facebookPage: {},
    mediaAssetId: 'm1',
  };
  const db = {
    scheduledPost: {
      findUnique: vi.fn().mockResolvedValue(post),
      update: vi.fn().mockResolvedValue(post),
    },
    publicationAttempt: {
      aggregate: vi.fn().mockResolvedValue({ _max: { attemptNumber: 5 } }),
      create: vi.fn().mockResolvedValue({ id: 'a1' }),
      update: vi.fn().mockResolvedValue({}),
    },
    mediaAsset: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn().mockImplementation((queries) => Promise.all(queries)),
  };
  const publisher = {
    publishPageComment: vi.fn().mockResolvedValue({ commentId: 'comment1' }),
    getPermalink: vi.fn().mockResolvedValue('https://www.facebook.com/video1'),
    publishVideo: vi.fn(),
    publishPhoto: vi.fn(),
  };
  const queue = { add: vi.fn() };
  const worker = new Processors(
    db as never,
    queue as never,
    publisher as never,
    {} as never,
    { decrypt: () => 'synthetic-token' } as never,
  );
  const job = { data: { version: 1, postId: 'p1', revision: 3 } } as never;
  return { worker, db, publisher, queue, job };
}

describe('comment retry processing', () => {
  it('only sends a comment and clears stale failure messages after success', async () => {
    const { worker, db, publisher, job } = setup();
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

  it.each(['COMPLETED', 'CANCELLED', 'PROCESSING_MEDIA'])(
    'does not comment on a %s job',
    async (status) => {
      const { worker, publisher, job } = setup(status);
      await worker.comment(job);
      expect(publisher.publishPageComment).not.toHaveBeenCalled();
    },
  );

  it('ignores a stale job from before the manual retry', async () => {
    const { worker, publisher, job } = setup('COMMENT_PENDING', 4);
    await worker.comment(job);
    expect(publisher.publishPageComment).not.toHaveBeenCalled();
  });

  it.each(['COMPLETED', 'COMMENT_PENDING', 'COMMENT_FAILED', 'PROCESSING_MEDIA'])(
    'does not restart publication or comments for %s',
    async (status) => {
      const { worker, db, queue, publisher, job } = setup(status);
      await worker.publish(job);
      expect(queue.add).not.toHaveBeenCalled();
      expect(db.scheduledPost.update).not.toHaveBeenCalled();
      expect(publisher.publishVideo).not.toHaveBeenCalled();
    },
  );
});
