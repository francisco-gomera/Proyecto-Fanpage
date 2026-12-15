import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MetaGraphClient } from './meta-graph.client';

describe('MetaGraphClient.listManagedPages', () => {
  beforeEach(() => {
    process.env.META_GRAPH_API_VERSION = 'v99.0';
    process.env.META_APP_SECRET = 'test-secret';
  });

  afterEach(() => vi.unstubAllGlobals());

  it('recorre todas las paginas usando el cursor after', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: 'page-1', name: 'Uno', access_token: 'token-1' }],
            paging: {
              cursors: { after: 'cursor con espacios' },
              next: 'https://graph.facebook.com/next',
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ id: 'page-2', name: 'Dos', access_token: 'token-2' }] }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const result = await new MetaGraphClient().listManagedPages('user-token');

    expect(result.map((page) => page.id)).toEqual(['page-1', 'page-2']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('after=cursor+con+espacios');
  });

  it('rechaza la sincronizacion completa si falla una pagina intermedia', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: 'page-1', name: 'Uno', access_token: 'token-1' }],
            paging: { cursors: { after: 'next' }, next: 'https://graph.facebook.com/next' },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 4, is_transient: true } }), { status: 429 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(new MetaGraphClient().listManagedPages('user-token')).rejects.toMatchObject({
      category: 'RATE_LIMIT',
      isTransient: true,
    });
  });
});

describe('MetaGraphClient analytics methods', () => {
  beforeEach(() => {
    process.env.META_GRAPH_API_VERSION = 'v99.0';
    process.env.META_APP_SECRET = 'test-secret';
  });

  afterEach(() => vi.unstubAllGlobals());

  it('obtiene el perfil analitico de una pagina con followers_count', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'page-123', followers_count: 5432 }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const client = new MetaGraphClient();
    const result = await client.getPageAnalyticsProfile('page-123', 'tok-abc');

    expect(result).toEqual({ id: 'page-123', followersCount: 5432 });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('page-123?fields=id%2Cfollowers_count');
  });

  it('devuelve followersCount null si la respuesta no lo contiene', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'page-123' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new MetaGraphClient();
    const result = await client.getPageAnalyticsProfile('page-123', 'tok-abc');

    expect(result).toEqual({ id: 'page-123', followersCount: null });
  });

  it('lista metricas de posts publicados con paginacion y filtros de fecha', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'post-1',
                created_time: '2026-09-20T10:00:00Z',
                reactions: { summary: { total_count: 42 } },
                comments: { summary: { total_count: 7 } },
              },
            ],
            paging: {
              cursors: { after: 'post_cursor_2' },
              next: 'https://graph.facebook.com/next_posts',
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'post-2',
                created_time: '2026-09-21T11:00:00Z',
                reactions: { summary: { total_count: 10 } },
                comments: { summary: { total_count: 2 } },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const client = new MetaGraphClient();
    const since = new Date('2026-09-01T00:00:00Z');
    const until = new Date('2026-09-25T00:00:00Z');

    const result = await client.listPublishedPostMetrics({
      pageId: 'page-123',
      pageToken: 'tok-abc',
      since,
      until,
    });

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      providerPostId: 'post-1',
      createdAt: new Date('2026-09-20T10:00:00Z'),
      likeCount: 42,
      commentCount: 7,
    });
    expect(result[1]).toEqual({
      providerPostId: 'post-2',
      createdAt: new Date('2026-09-21T11:00:00Z'),
      likeCount: 10,
      commentCount: 2,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('since=1788220800');
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('after=post_cursor_2');
  });

  it('obtiene views diarias parseadas a BigInt con fechas UTC', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              name: 'page_media_view',
              period: 'day',
              values: [
                { value: 120, end_time: '2026-09-21T07:00:00+0000' },
                { value: 350, end_time: '2026-09-22T07:00:00+0000' },
              ],
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new MetaGraphClient();
    const result = await client.getDailyPageViews({
      pageId: 'page-123',
      pageToken: 'tok-abc',
    });

    expect(result).toEqual([
      { date: new Date('2026-09-21T00:00:00.000Z'), views: 120n },
      { date: new Date('2026-09-22T00:00:00.000Z'), views: 350n },
    ]);
  });

  it('lanza ANALYTICS_PERMISSION_REQUIRED ante error de permisos en insights', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 10, message: 'Permission denied' } }), {
        status: 403,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new MetaGraphClient();
    await expect(
      client.getDailyPageViews({ pageId: 'page-123', pageToken: 'tok-abc' }),
    ).rejects.toMatchObject({
      category: 'PERMISSION',
      code: 'ANALYTICS_PERMISSION_REQUIRED',
      userMessage: 'Reautoriza Facebook para habilitar Analíticas.',
    });
  });
});

describe('MetaGraphClient comments methods', () => {
  beforeEach(() => {
    process.env.META_GRAPH_API_VERSION = 'v99.0';
    process.env.META_APP_SECRET = 'test-secret';
  });

  afterEach(() => vi.unstubAllGlobals());

  it('lista published_posts con conteo de comentarios y cursor', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'page_post_1',
              message: 'Publicación reciente',
              created_time: '2026-12-10T12:00:00Z',
              full_picture: 'https://cdn.example/img.jpg',
              permalink_url: 'https://www.facebook.com/page/posts/1',
              comments: { summary: { total_count: 5 } },
            },
          ],
          paging: { cursors: { after: 'cur_posts_2' }, next: 'https://graph.facebook.com/next' },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await new MetaGraphClient().listPagePublishedPosts({
      pageId: 'fb_page_1',
      pageToken: 'page_tok',
    });

    expect(res).toEqual({
      data: [
        {
          id: 'page_post_1',
          message: 'Publicación reciente',
          createdTime: '2026-12-10T12:00:00Z',
          fullPicture: 'https://cdn.example/img.jpg',
          permalinkUrl: 'https://www.facebook.com/page/posts/1',
          commentCount: 5,
        },
      ],
      nextCursor: 'cur_posts_2',
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('fb_page_1/published_posts');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('appsecret_proof=');
  });

  it('lista comentarios de una publicacion con order=reverse_chronological y cursor', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'c_1',
              message: 'Excelente contenido',
              from: {
                id: 'u_1',
                name: 'Ana',
                picture: { data: { url: 'https://pic.example/ana.jpg' } },
              },
              created_time: '2026-12-14T10:00:00Z',
              like_count: 3,
              comment_count: 1,
              is_hidden: false,
            },
          ],
          paging: { cursors: { after: 'cur_c_2' }, next: 'https://graph.facebook.com/next' },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await new MetaGraphClient().listPostComments({
      postId: 'page_post_1',
      pageToken: 'page_tok',
      after: 'cur_c_1',
    });

    expect(res).toEqual({
      data: [
        {
          id: 'c_1',
          message: 'Excelente contenido',
          createdTime: '2026-12-14T10:00:00Z',
          likeCount: 3,
          commentCount: 1,
          isHidden: false,
          author: {
            id: 'u_1',
            name: 'Ana',
            pictureUrl: 'https://pic.example/ana.jpg',
          },
        },
      ],
      nextCursor: 'cur_c_2',
    });
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain('order=reverse_chronological');
    expect(url).toContain('after=cur_c_1');
  });

  it('responde a un comentario sin reintentar escrituras ante fallo transitorio', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'reply_1' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 4, is_transient: true } }), { status: 429 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const client = new MetaGraphClient();
    const ok = await client.replyToComment({
      commentId: 'c_1',
      pageToken: 'page_tok',
      message: 'Gracias por comentar',
    });
    expect(ok).toEqual({ commentId: 'reply_1' });
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');

    await expect(
      client.replyToComment({
        commentId: 'c_1',
        pageToken: 'page_tok',
        message: 'Otro intento',
      }),
    ).rejects.toMatchObject({ category: 'RATE_LIMIT' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('preserva error.message, code y subcode en MetaApiError y clasifica code 368 sin reintentos', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            message:
              'Limitamos la frecuencia con la que puedes publicar o comentar (access_token=secret123)',
            code: 368,
            error_subcode: 1390008,
            fbtrace_id: 'trace_368',
          },
        }),
        { status: 400 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new MetaGraphClient().replyToComment({
        commentId: '122100715101571125_2047394693296501',
        pageToken: 'page_tok',
        message: 'Hola',
      }),
    ).rejects.toMatchObject({
      category: 'RATE_LIMIT',
      code: '368',
      subcode: '1390008',
      isTransient: false,
      providerRequestId: 'trace_368',
      providerMessage:
        'Limitamos la frecuencia con la que puedes publicar o comentar (access_token=[REDACTED])',
    });
  });

  it('resuelve videoId o postId sin prefijo al formato {pageId}_{postId}', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: '1539573381383830', post_id: '122113320399561795' }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message: '(#12) singular statuses API is deprecated for versions v2.4 and higher',
              code: 12,
            },
          }),
          { status: 400 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const client = new MetaGraphClient();
    const fromVideo = await client.resolveVideoOrObjectPostId({
      objectId: '1539573381383830',
      pageId: '1420558237818608',
      pageToken: 'page_tok',
    });
    expect(fromVideo).toBe('1420558237818608_122113320399561795');

    const fromUnprefixedPost = await client.resolveVideoOrObjectPostId({
      objectId: '122112824403563097',
      pageId: '1528313347029165',
      pageToken: 'page_tok',
    });
    expect(fromUnprefixedPost).toBe('1528313347029165_122112824403563097');
  });
});
