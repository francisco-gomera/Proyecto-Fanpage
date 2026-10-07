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
