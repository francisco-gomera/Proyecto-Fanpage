'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import type {
  CommentPagePostDto,
  CommentPostsPageDto,
  SafeFacebookPageDto,
} from '@fanpage/contracts';
import { MessageSquare, RefreshCw, ShieldAlert } from 'lucide-react';
import { AppShell } from '../../components/app-shell';
import { CommentsPanel, formatRelativeDate } from '../../components/comments-panel';
import { FacebookExternalLink } from '../../components/facebook-external-link';
import { api, isAuthOrPermissionApiError } from '../../lib/api';

export default function CommentsPage() {
  const [pages, setPages] = useState<SafeFacebookPageDto[]>([]);
  const [pagesLoading, setPagesLoading] = useState(true);
  const [pagesError, setPagesError] = useState<string | null>(null);

  const [selectedPageId, setSelectedPageId] = useState<string>('');
  const [postsState, setPostsState] = useState<{
    pageId: string;
    items: CommentPagePostDto[];
    nextCursor: string | null;
  }>({ pageId: '', items: [], nextCursor: null });
  const [postsLoading, setPostsLoading] = useState(false);
  const [postsLoadingMore, setPostsLoadingMore] = useState(false);
  const [postsError, setPostsError] = useState<string | null>(null);
  const [postsNeedsReconnect, setPostsNeedsReconnect] = useState(false);

  const [selectedPostId, setSelectedPostId] = useState<string>('');
  const postsRequestSeqRef = useRef(0);
  const postsAbortRef = useRef<AbortController | null>(null);

  const posts = useMemo(
    () => (postsState.pageId === selectedPageId ? postsState.items : []),
    [postsState, selectedPageId],
  );
  const postsNextCursor = postsState.pageId === selectedPageId ? postsState.nextCursor : null;

  const selectedPage = useMemo(
    () => pages.find((page) => page.id === selectedPageId) ?? null,
    [pages, selectedPageId],
  );

  const selectedPost = useMemo(
    () => posts.find((post) => post.id === selectedPostId) ?? null,
    [posts, selectedPostId],
  );

  const loadPages = useCallback(async () => {
    setPagesLoading(true);
    setPagesError(null);
    try {
      const items = await api<SafeFacebookPageDto[]>('/facebook/pages');
      const connected = items.filter(
        (item) => item.selectionStatus === 'SELECTED' && item.accessStatus === 'ACTIVE',
      );
      setPages(connected);
      setSelectedPageId((current) => {
        if (current && connected.some((p) => p.id === current)) return current;
        return connected[0]?.id ?? '';
      });
    } catch (err) {
      setPagesError(
        err instanceof Error ? err.message : 'No se pudieron cargar las Facebook Pages.',
      );
    } finally {
      setPagesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPages();
  }, [loadPages]);

  const loadPosts = useCallback(async (pageId: string, cursor?: string) => {
    if (!pageId) return;
    postsAbortRef.current?.abort();
    const controller = new AbortController();
    postsAbortRef.current = controller;
    const reqId = ++postsRequestSeqRef.current;

    if (cursor) {
      setPostsLoadingMore(true);
    } else {
      setPostsLoading(true);
      setPostsError(null);
      setPostsNeedsReconnect(false);
    }

    try {
      const params = new URLSearchParams({ pageId });
      if (cursor) params.set('after', cursor);

      const res = await api<CommentPostsPageDto>(`/comments/posts?${params.toString()}`, {
        signal: controller.signal,
      });
      if (reqId !== postsRequestSeqRef.current || controller.signal.aborted) return;

      setPostsState((prev) => ({
        pageId,
        items: cursor && prev.pageId === pageId ? [...prev.items, ...res.data] : res.data,
        nextCursor: res.nextCursor,
      }));
      if (!cursor) {
        setSelectedPostId((current) => {
          if (current && res.data.some((p) => p.id === current)) return current;
          return res.data[0]?.id ?? '';
        });
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        reqId !== postsRequestSeqRef.current ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      setPostsError(
        err instanceof Error ? err.message : 'No se pudieron cargar las publicaciones.',
      );
      setPostsNeedsReconnect(isAuthOrPermissionApiError(err));
    } finally {
      if (reqId === postsRequestSeqRef.current) {
        setPostsLoading(false);
        setPostsLoadingMore(false);
      }
    }
  }, []);

  useEffect(() => {
    postsAbortRef.current?.abort();
    postsRequestSeqRef.current += 1;
    setSelectedPostId('');
    setPostsError(null);
    setPostsNeedsReconnect(false);

    if (!selectedPageId) {
      setPostsState({ pageId: '', items: [], nextCursor: null });
      return;
    }
    setPostsState({ pageId: selectedPageId, items: [], nextCursor: null });
    void loadPosts(selectedPageId);
  }, [selectedPageId, loadPosts]);

  return (
    <AppShell>
      <div className="topline">
        <div>
          <div className="eyebrow">Interacción</div>
          <h1 className="title">Comentarios</h1>
          <p className="subtitle">
            Revisa comentarios recientes de tus publicaciones y responde como cada Facebook Page.
          </p>
        </div>
        {selectedPageId && (
          <div className="actions">
            <button
              type="button"
              className="btn secondary"
              disabled={postsLoading}
              onClick={() => loadPosts(selectedPageId)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <RefreshCw size={15} />
              Actualizar publicaciones
            </button>
          </div>
        )}
      </div>

      {pagesLoading && <div className="card">Cargando Facebook Pages conectadas…</div>}

      {!pagesLoading && pagesError && (
        <div className="card">
          <div className="error" style={{ marginBottom: 12 }}>
            {pagesError}
          </div>
          <button type="button" className="btn secondary" onClick={() => loadPages()}>
            Reintentar
          </button>
        </div>
      )}

      {!pagesLoading && !pagesError && pages.length === 0 && (
        <div className="card">
          <p style={{ margin: '0 0 12px', color: 'var(--muted)' }}>
            No tienes Facebook Pages conectadas y activas para leer comentarios.
          </p>
          <Link href="/pages" className="btn">
            Configurar Facebook Pages
          </Link>
        </div>
      )}

      {!pagesLoading && !pagesError && pages.length > 0 && (
        <>
          <section className="card" style={{ marginBottom: 20 }}>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="comments-page-select">Facebook Page</label>
              <select
                id="comments-page-select"
                value={selectedPageId}
                onChange={(event) => {
                  setSelectedPageId(event.target.value);
                  setSelectedPostId('');
                }}
              >
                {pages.map((page) => (
                  <option key={page.id} value={page.id}>
                    {page.name}
                  </option>
                ))}
              </select>
            </div>
          </section>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(280px, 380px) minmax(0, 1fr)',
              gap: 20,
              alignItems: 'start',
            }}
          >
            <section className="card">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 12,
                }}
              >
                <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Publicaciones recientes</h2>
              </div>

              {postsNeedsReconnect && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: '#fef3c7',
                    border: '1px solid #fde68a',
                    color: '#92400e',
                    marginBottom: 12,
                    fontSize: '0.84rem',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                    <ShieldAlert size={15} />
                    <span>Necesitas reconectar Facebook para acceder a las publicaciones.</span>
                  </div>
                  <Link href="/settings/facebook" className="btn secondary">
                    Reconectar Facebook
                  </Link>
                </div>
              )}

              {postsLoading && (
                <p style={{ color: 'var(--muted)', fontSize: '0.9rem' }}>
                  Cargando publicaciones de la Page…
                </p>
              )}

              {!postsLoading && postsError && (
                <div>
                  <div className="error" style={{ marginBottom: 10 }}>
                    {postsError}
                  </div>
                  <button
                    type="button"
                    className="btn secondary"
                    onClick={() => loadPosts(selectedPageId)}
                  >
                    Reintentar
                  </button>
                </div>
              )}

              {!postsLoading && !postsError && posts.length === 0 && (
                <p style={{ color: 'var(--muted)', fontSize: '0.9rem', margin: 0 }}>
                  Esta Page no tiene publicaciones recientes disponibles.
                </p>
              )}

              {!postsLoading && posts.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {posts.map((post) => {
                    const isSelected = post.id === selectedPostId;
                    return (
                      <button
                        key={post.id}
                        type="button"
                        onClick={() => setSelectedPostId(post.id)}
                        style={{
                          textAlign: 'left',
                          width: '100%',
                          padding: 12,
                          borderRadius: 10,
                          border: isSelected
                            ? '1.5px solid #4f46e5'
                            : '1px solid var(--border, #e2e8f0)',
                          background: isSelected ? '#eef2ff' : '#ffffff',
                          cursor: 'pointer',
                          display: 'flex',
                          gap: 10,
                          alignItems: 'flex-start',
                        }}
                      >
                        {post.fullPicture && (
                          <img
                            src={post.fullPicture}
                            alt=""
                            style={{
                              width: 52,
                              height: 52,
                              borderRadius: 8,
                              objectFit: 'cover',
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              fontSize: '0.88rem',
                              fontWeight: 600,
                              color: 'var(--ink)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              display: '-webkit-box',
                              WebkitLineClamp: 2,
                              WebkitBoxOrient: 'vertical',
                              marginBottom: 6,
                            }}
                          >
                            {post.message || 'Publicación sin texto'}
                          </div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              fontSize: '0.76rem',
                              color: 'var(--muted)',
                            }}
                          >
                            <span>{formatRelativeDate(post.createdTime)}</span>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontWeight: 700,
                                color: '#4338ca',
                              }}
                            >
                              <MessageSquare size={12} /> {post.commentCount}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}

                  {postsNextCursor && (
                    <button
                      type="button"
                      className="btn secondary"
                      disabled={postsLoadingMore}
                      onClick={() => loadPosts(selectedPageId, postsNextCursor)}
                    >
                      {postsLoadingMore ? 'Cargando más…' : 'Cargar más publicaciones'}
                    </button>
                  )}
                </div>
              )}
            </section>

            <section className="card">
              {selectedPage && selectedPost ? (
                <>
                  <div
                    style={{
                      paddingBottom: 14,
                      marginBottom: 16,
                      borderBottom: '1px solid var(--border, #e2e8f0)',
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: '0.78rem', color: 'var(--muted)', marginBottom: 4 }}>
                        Publicación seleccionada · {formatRelativeDate(selectedPost.createdTime)}
                      </div>
                      <p style={{ margin: 0, fontSize: '0.95rem', color: 'var(--ink)' }}>
                        {selectedPost.message || 'Publicación sin texto'}
                      </p>
                    </div>
                    {selectedPost.permalinkUrl && (
                      <FacebookExternalLink
                        url={selectedPost.permalinkUrl}
                        className="btn secondary"
                        style={{ fontSize: '0.8rem', padding: '6px 12px' }}
                      />
                    )}
                  </div>

                  <CommentsPanel
                    key={`${selectedPage.id}:${selectedPost.id}`}
                    pageId={selectedPage.id}
                    postId={selectedPost.id}
                    pageName={selectedPage.name}
                  />
                </>
              ) : (
                <div style={{ padding: '24px 0', color: 'var(--muted)', fontSize: '0.92rem' }}>
                  Selecciona una publicación de la izquierda para ver y responder sus comentarios.
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </AppShell>
  );
}
