import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetaFacebookPublisher } from './facebook-publisher';

describe('publisher contract & retry budget', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('exposes independent comment and reconciliation operations', () => {
    const publisher = new MetaFacebookPublisher();
    expect(typeof publisher.publishPageComment).toBe('function');
    expect(typeof publisher.reconcilePublishedPost).toBe('function');
  });

  it('classifies network disconnection on POST as AMBIGUOUS_WRITE to prevent duplicate publication', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('sensitive URL'), { code: 'ECONNRESET' }),
        }),
      ),
    );

    await expect(
      new MetaFacebookPublisher().publishPageComment({
        objectId: 'video1',
        token: 'synthetic-token',
        message: 'Test',
      }),
    ).rejects.toMatchObject({
      code: 'AMBIGUOUS_WRITE',
      category: 'AMBIGUOUS_WRITE',
      retryable: false,
    });
  });

  it('allows GET requests to preserve network error code and mark retryable', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('sensitive URL'), { code: 'ETIMEDOUT' }),
        }),
      ),
    );

    await expect(
      new MetaFacebookPublisher().getVideoStatus({
        objectId: 'video1',
        token: 'synthetic-token',
      }),
    ).rejects.toMatchObject({
      code: 'ETIMEDOUT',
      category: 'TRANSIENT',
      retryable: true,
    });
  });

  it('preserves the Meta code when Facebook rejects a request', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: 190, message: 'Invalid token' },
          }),
          { status: 400 },
        ),
      ),
    );

    await expect(
      new MetaFacebookPublisher().publishPageComment({
        objectId: 'video1',
        token: 'synthetic-token',
        message: 'Test',
      }),
    ).rejects.toMatchObject({ code: '190', category: 'AUTH', retryable: false });
  });

  it('reconciles published post when matching item is found in page feed', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'fb_post_123',
                message: 'Mi historia fotográfica',
                created_time: '2026-09-23T10:00:00Z',
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );

    const result = await new MetaFacebookPublisher().reconcilePublishedPost({
      pageId: 'page_1',
      token: 'synthetic-token',
      type: 'IMAGE',
      message: 'Mi historia fotográfica',
    });

    expect(result).toEqual({
      objectId: 'fb_post_123',
      postId: 'fb_post_123',
      processingRequired: false,
    });
  });

  it('returns null during reconciliation if no matching post is found', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'fb_post_other',
                message: 'Otra publicación',
                created_time: '2026-09-23T10:00:00Z',
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );

    const result = await new MetaFacebookPublisher().reconcilePublishedPost({
      pageId: 'page_1',
      token: 'synthetic-token',
      type: 'IMAGE',
      message: 'Texto no existente',
    });

    expect(result).toBeNull();
  });
});
