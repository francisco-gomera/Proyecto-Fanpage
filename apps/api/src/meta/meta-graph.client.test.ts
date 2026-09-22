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
