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

  it('publishes AI Reel via START -> TRANSFER (file_url) -> FINISH with is_ai_generated=true and without thumbUrl or postId fabrication', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const fetchMock = vi
      .fn()
      // 1. START
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            video_id: 'reel_vid_1',
            upload_url: 'https://rupload.facebook.com/video-upload/v26.0/reel_vid_1',
          }),
          { status: 200 },
        ),
      )
      // 2. TRANSFER file_url
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }))
      // 3. FINISH
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }));

    vi.stubGlobal('fetch', fetchMock);

    const sessionCalls: any[] = [];
    const phaseCalls: any[] = [];

    const result = await new MetaFacebookPublisher().publishReel({
      pageId: 'page_1',
      token: 'super-secret-page-token',
      mediaUrl: 'https://signed.r2.cloudflarestorage.com/video.mp4?X-Amz-Signature=topsecret',
      message: 'Mi Reel con IA',
      isAiGenerated: true,
      thumbUrl: 'https://signed.r2.cloudflarestorage.com/thumb.jpg',
      onUploadSessionStarted: async (s) => {
        sessionCalls.push(s);
      },
      onUploadPhaseReached: async (p) => {
        phaseCalls.push(p);
      },
    });

    expect(result).toEqual({
      objectId: 'reel_vid_1',
      processingRequired: true,
    });
    expect(result.postId).toBeUndefined();
    expect(sessionCalls).toEqual([{ videoId: 'reel_vid_1', phase: 'START' }]);
    expect(phaseCalls).toEqual(['TRANSFER', 'FINISH']);

    // Check START call
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/v26.0/page_1/video_reels');
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('upload_phase=start');

    // Check TRANSFER rupload call uses Authorization: OAuth and file_url
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      'https://rupload.facebook.com/video-upload/v26.0/reel_vid_1',
    );
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({
      Authorization: 'OAuth super-secret-page-token',
      file_url: 'https://signed.r2.cloudflarestorage.com/video.mp4?X-Amz-Signature=topsecret',
    });

    // Check FINISH sends is_ai_generated=true and omits thumb_url
    const finishBody = String(fetchMock.mock.calls[2]?.[1]?.body);
    expect(finishBody).toContain('upload_phase=finish');
    expect(finishBody).toContain('video_id=reel_vid_1');
    expect(finishBody).toContain('video_state=PUBLISHED');
    expect(finishBody).toContain('is_ai_generated=true');
    expect(finishBody).not.toContain('thumb_url');

    // Verify no logs leaked tokens or signed URLs
    const loggedText = stdoutSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(loggedText).not.toContain('super-secret-page-token');
    expect(loggedText).not.toContain('X-Amz-Signature=topsecret');
    stdoutSpy.mockRestore();
  });

  it('omits is_ai_generated on FINISH when isAiGenerated is false and supports binary fallback upload', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');
    const { Readable } = await import('node:stream');

    const fetchMock = vi
      .fn()
      // 1. START
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            video_id: 'reel_vid_2',
            upload_url: 'https://rupload.facebook.com/video-upload/v26.0/reel_vid_2',
          }),
          { status: 200 },
        ),
      )
      // 2. TRANSFER file_url rejected by Meta
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 1363127, message: 'URL blocked' } }), {
          status: 400,
        }),
      )
      // 3. Status check before fallback
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: { uploading_phase: { status: 'not_started', bytes_transfered: 0 } },
          }),
          { status: 200 },
        ),
      )
      // 4. TRANSFER binary streaming
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }))
      // 5. FINISH
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }));

    vi.stubGlobal('fetch', fetchMock);

    await new MetaFacebookPublisher().publishReel({
      pageId: 'page_1',
      token: 'tok',
      mediaUrl: 'https://signed.r2/blocked.mp4',
      message: 'Sin marca IA',
      isAiGenerated: false,
      openMediaStream: async () => ({
        stream: Readable.from([Buffer.from('video-bytes')]),
        sizeBytes: 11,
      }),
    });

    // Binary transfer headers
    expect(fetchMock.mock.calls[3]?.[1]?.headers).toMatchObject({
      Authorization: 'OAuth tok',
      offset: '0',
      file_size: '11',
      'Content-Type': 'application/octet-stream',
    });

    // FINISH omits is_ai_generated completely
    const finishBody = String(fetchMock.mock.calls[4]?.[1]?.body);
    expect(finishBody).not.toContain('is_ai_generated');
  });

  it('resumes interrupted TRANSFER using bytes_transfered on OffsetInvalidError / PartialRequestError', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');
    const { Readable } = await import('node:stream');

    const fetchMock = vi
      .fn()
      // 1. Status check on existing session
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: { uploading_phase: { status: 'in_progress', bytes_transfered: 500 } },
          }),
          { status: 200 },
        ),
      )
      // 2. Binary transfer at offset 500 hits OffsetInvalidError
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            debug_info: { type: 'OffsetInvalidError', message: 'Offset mismatch', retriable: true },
          }),
          { status: 400 },
        ),
      )
      // 3. Re-query bytes_transfered
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: { uploading_phase: { status: 'in_progress', bytes_transfered: 1024 } },
          }),
          { status: 200 },
        ),
      )
      // 4. Resume binary transfer at offset 1024
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }))
      // 5. FINISH
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }));

    vi.stubGlobal('fetch', fetchMock);
    const offsetsSeen: number[] = [];

    const result = await new MetaFacebookPublisher().publishReel({
      pageId: 'page_1',
      token: 'tok',
      mediaUrl: 'https://signed.r2/v.mp4',
      message: 'Reanudado',
      isAiGenerated: true,
      existingUploadVideoId: 'reel_existing',
      existingUploadPhase: 'START',
      openMediaStream: async (offset = 0) => {
        offsetsSeen.push(offset);
        return { stream: Readable.from([Buffer.from('chunk')]), sizeBytes: 2048 };
      },
    });

    expect(offsetsSeen).toEqual([500, 1024]);
    expect(result.objectId).toBe('reel_existing');
  });

  it('classifies FINISH network failure as AMBIGUOUS_WRITE without blind retry, while START network error is retryable TRANSIENT', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');

    // START failure
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValueOnce(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
        }),
      ),
    );
    await expect(
      new MetaFacebookPublisher().publishReel({
        pageId: 'page_1',
        token: 'tok',
        mediaUrl: 'https://signed.r2/v.mp4',
        message: 'Start fail',
        isAiGenerated: true,
      }),
    ).rejects.toMatchObject({ category: 'TRANSIENT', retryable: true });

    // FINISH failure (must NOT retry and must throw AMBIGUOUS_WRITE)
    const finishFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            video_id: 'reel_vid_ambig',
            upload_url: 'https://rupload.facebook.com/video-upload/v26.0/reel_vid_ambig',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }))
      .mockRejectedValueOnce(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('socket cut'), { code: 'ECONNRESET' }),
        }),
      );
    vi.stubGlobal('fetch', finishFetch);

    await expect(
      new MetaFacebookPublisher().publishReel({
        pageId: 'page_1',
        token: 'tok',
        mediaUrl: 'https://signed.r2/v.mp4',
        message: 'Finish ambig',
        isAiGenerated: true,
      }),
    ).rejects.toMatchObject({
      code: 'AMBIGUOUS_WRITE',
      category: 'AMBIGUOUS_WRITE',
      retryable: false,
    });
    expect(finishFetch).toHaveBeenCalledTimes(3);
  });

  it('handles Reel Meta validation/processing errors (1363040, 1363128, 1363129, ProcessingFailedError) and reconciles via /video_reels', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');

    // ProcessingFailedError on rupload
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              video_id: 'reel_err_1',
              upload_url: 'https://rupload.facebook.com/video-upload/v26.0/reel_err_1',
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              success: false,
              debug_info: {
                type: 'ProcessingFailedError',
                message: 'Video processing failed (1363040)',
              },
            }),
            { status: 400 },
          ),
        ),
    );

    await expect(
      new MetaFacebookPublisher().publishReel({
        pageId: 'page_1',
        token: 'tok',
        mediaUrl: 'https://signed.r2/v.mp4',
        message: 'Err',
        isAiGenerated: true,
      }),
    ).rejects.toMatchObject({ category: 'VALIDATION', retryable: false });

    // Error subcodes 1363128 / 1363129 on FINISH
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              video_id: 'reel_err_2',
              upload_url: 'https://rupload.facebook.com/video-upload/v26.0/reel_err_2',
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              error: { code: 100, error_subcode: 1363128, message: 'Invalid Reel' },
            }),
            { status: 400 },
          ),
        ),
    );
    await expect(
      new MetaFacebookPublisher().publishReel({
        pageId: 'page_1',
        token: 'tok',
        mediaUrl: 'https://signed.r2/v.mp4',
        message: 'Err subcode',
        isAiGenerated: true,
      }),
    ).rejects.toMatchObject({ code: '100', category: 'VALIDATION', retryable: false });

    // Reconcile Reels preferring persistedVideoId even with duplicate descriptions
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              data: [
                { id: 'reel_a', description: 'Mismo texto', updated_time: '2026-12-14T15:00:00Z' },
                { id: 'reel_b', description: 'Mismo texto', updated_time: '2026-12-14T15:01:00Z' },
              ],
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ status: { publishing_phase: { status: 'complete' } } }), {
            status: 200,
          }),
        ),
    );

    const reconciled = await new MetaFacebookPublisher().reconcilePublishedPost({
      pageId: 'page_1',
      token: 'tok',
      type: 'VIDEO',
      message: 'Mismo texto',
      isAiGenerated: true,
      persistedVideoId: 'reel_b',
    });

    expect(reconciled).toEqual({
      objectId: 'reel_b',
      processingRequired: false,
    });
  });

  it('normalizes numeric post_id with {pageId}_ in getReelIdentifiers and getVideoIdentifiers', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              permalink_url: '/reel/1539573381383830/',
              post_id: '122113320399561795',
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              permalink_url: 'https://www.facebook.com/reel/1447996107436601/',
              post_id: '1295402930325989_99887766',
            }),
            { status: 200 },
          ),
        ),
    );

    const publisher = new MetaFacebookPublisher();
    const reelIds = await publisher.getReelIdentifiers({
      videoId: '1539573381383830',
      pageId: '1420558237818608',
      token: 'tok',
    });
    expect(reelIds).toEqual({
      permalink: 'https://www.facebook.com/reel/1539573381383830/',
      postId: '1420558237818608_122113320399561795',
    });

    const videoIds = await publisher.getVideoIdentifiers({
      videoId: '1447996107436601',
      pageId: '1295402930325989',
      token: 'tok',
    });
    expect(videoIds).toEqual({
      permalink: 'https://www.facebook.com/reel/1447996107436601/',
      postId: '1295402930325989_99887766',
    });
  });
});
