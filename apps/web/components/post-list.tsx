'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { api } from '../lib/api';

type Post = {
  id: string;
  publicationGroupId?: string | null;
  message: string;
  status: string;
  scheduledFor?: string;
  publishedAt?: string;
  facebookPermalink?: string;
  facebookPage: { name: string; pictureUrl?: string | null };
  mediaAsset?: { type: string; originalName: string } | null;
  previewUrl?: string | null;
  lastErrorMessage?: string;
};

type HistoryResponse = {
  data: Post[];
  nextCursor: string | null;
  hasMore: boolean;
};

const label: Record<string, string> = {
  PUBLISH_FAILED: 'Publicación fallida',
  COMMENT_FAILED: 'Post publicado · comentario fallido',
  COMMENT_PENDING: 'Post publicado · comentario pendiente',
  COMPLETED: 'Completado',
  SCHEDULED: 'Programado',
  WAITING_MEDIA: 'Preparando archivo...',
  QUEUED: 'En cola',
  PROCESSING_MEDIA: 'Procesando video',
  CANCELLED: 'Cancelada / Ignorada',
};

export function PostList({ mode }: { mode: 'calendar' | 'history' }) {
  const [posts, setPosts] = useState<Post[]>([]);
  const [error, setError] = useState('');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pendingIds, setPendingIds] = useState<string[]>([]);
  const [failedPreviews, setFailedPreviews] = useState<Record<string, boolean>>({});

  const loadInitialPosts = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (mode === 'history') {
        const res = await api<HistoryResponse>('/posts/history?limit=50');
        setPosts(res.data);
        setNextCursor(res.nextCursor);
        setHasMore(res.hasMore);
      } else {
        const res = await api<{ data: Post[] }>('/posts?limit=50');
        setPosts(res.data);
        setHasMore(false);
        setNextCursor(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al cargar publicaciones');
    } finally {
      setLoading(false);
    }
  }, [mode]);

  useEffect(() => {
    loadInitialPosts();
  }, [loadInitialPosts]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const endpoint =
        mode === 'history'
          ? `/posts/history?limit=50&cursor=${encodeURIComponent(nextCursor)}`
          : `/posts?limit=50&cursor=${encodeURIComponent(nextCursor)}`;
      const res = await api<HistoryResponse>(endpoint);
      setPosts((prev) => [...prev, ...res.data]);
      setNextCursor(res.nextCursor);
      setHasMore(res.hasMore);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al cargar más publicaciones');
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleIgnore(e: React.MouseEvent, postId: string) {
    e.preventDefault();
    e.stopPropagation();
    try {
      await api(`/posts/${postId}/ignore`, { method: 'POST' });
      loadInitialPosts();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Error al ignorar la publicación');
    }
  }

  async function handleRetry(e: React.MouseEvent, post: Post) {
    e.preventDefault();
    e.stopPropagation();
    if (pendingIds.includes(post.id)) return;
    setPendingIds((ids) => [...ids, post.id]);
    setError('');
    try {
      const action = post.status === 'COMMENT_FAILED' ? 'retry-comment' : 'retry-publish';
      await api(`/posts/${post.id}/${action}`, { method: 'POST' });
      loadInitialPosts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al reintentar la publicación');
      loadInitialPosts();
    } finally {
      setPendingIds((ids) => ids.filter((id) => id !== post.id));
    }
  }

  const rawShown =
    mode === 'history'
      ? posts.filter((p) =>
          ['COMPLETED', 'PUBLISHED', 'PUBLISH_FAILED', 'COMMENT_FAILED'].includes(p.status),
        )
      : posts;

  const groupedShown = useMemo(() => {
    const groups = new Map<string, Post[]>();
    for (const p of rawShown) {
      let gKey = p.publicationGroupId;
      if (!gKey) {
        const timeKey = p.scheduledFor
          ? new Date(p.scheduledFor).toISOString().slice(0, 16)
          : p.publishedAt
            ? new Date(p.publishedAt).toISOString().slice(0, 16)
            : 'notime';
        gKey = p.mediaAsset?.originalName
          ? `media_${p.mediaAsset.originalName}_${timeKey}`
          : `msg_${p.message}_${timeKey}`;
      }

      const g = groups.get(gKey) ?? [];
      g.push(p);
      groups.set(gKey, g);
    }

    const result = [];
    for (const group of groups.values()) {
      const primary = group[0];
      if (!primary) continue;

      const pages = group.map((item) => ({
        id: item.id,
        name: item.facebookPage?.name || 'Facebook Page',
        status: item.status,
        permalink: item.facebookPermalink,
        lastErrorMessage: item.lastErrorMessage,
        rawPost: item,
      }));

      const failedPages = group.filter((item) =>
        ['PUBLISH_FAILED', 'COMMENT_FAILED'].includes(item.status),
      );
      const allCompleted = group.every((item) => ['COMPLETED', 'PUBLISHED'].includes(item.status));

      let overallStatus = primary.status;
      if (failedPages.length > 0) {
        overallStatus = 'PUBLISH_FAILED';
      } else if (allCompleted) {
        overallStatus = 'COMPLETED';
      }

      result.push({
        id: primary.id,
        primaryPost: primary,
        allPosts: group,
        pageCount: group.length,
        pages,
        failedPages,
        status: overallStatus,
        message: primary.message,
        mediaAsset: primary.mediaAsset,
        previewUrl: primary.previewUrl,
        scheduledFor: primary.scheduledFor,
        publishedAt: primary.publishedAt,
      });
    }
    return result;
  }, [rawShown]);

  return (
    <>
      {error && <div className="error">{error}</div>}
      {loading && !posts.length ? (
        <div className="card" style={{ textAlign: 'center', padding: '32px' }}>
          <p className="muted">Cargando publicaciones...</p>
        </div>
      ) : null}
      <div className="list">
        {groupedShown.map((p) => {
          const isPreviewBroken = p.id in failedPreviews && failedPreviews[p.id];

          return (
            <article
              className="row"
              key={p.id}
              style={{ display: 'flex', alignItems: 'flex-start', gap: 16, padding: '16px 18px' }}
            >
              {p.previewUrl && !isPreviewBroken ? (
                <div
                  style={{
                    position: 'relative',
                    width: 68,
                    height: 68,
                    flexShrink: 0,
                    borderRadius: 10,
                    overflow: 'hidden',
                    backgroundColor: '#0f172a',
                    border: '1px solid var(--border)',
                  }}
                >
                  <img
                    src={p.previewUrl}
                    alt="Miniatura"
                    loading="lazy"
                    decoding="async"
                    width={68}
                    height={68}
                    onError={() => setFailedPreviews((prev) => ({ ...prev, [p.id]: true }))}
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                  {p.mediaAsset?.type === 'VIDEO' && (
                    <span
                      style={{
                        position: 'absolute',
                        bottom: 3,
                        right: 3,
                        backgroundColor: 'rgba(0,0,0,0.75)',
                        color: '#fff',
                        fontSize: '0.65rem',
                        padding: '1px 5px',
                        borderRadius: 4,
                        fontWeight: 700,
                      }}
                    >
                      ▶
                    </span>
                  )}
                </div>
              ) : p.previewUrl && isPreviewBroken ? (
                <div
                  style={{
                    width: 68,
                    height: 68,
                    flexShrink: 0,
                    borderRadius: 10,
                    backgroundColor: '#f1f5f9',
                    border: '1px dashed #cbd5e1',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '0.65rem',
                    color: '#64748b',
                    textAlign: 'center',
                    padding: 4,
                  }}
                  title="No se pudo cargar la vista previa"
                >
                  <span>⚠️</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      setFailedPreviews((prev) => ({ ...prev, [p.id]: false }));
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: '#4f46e5',
                      fontSize: '0.62rem',
                      cursor: 'pointer',
                      padding: 0,
                      marginTop: 2,
                    }}
                  >
                    Reintentar
                  </button>
                </div>
              ) : null}

              <div style={{ flex: 1, minWidth: 0 }}>
                {/* HEADER: Multi-Page or Single Page Name */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Link href={`/posts/${p.id}`} style={{ textDecoration: 'none' }}>
                    <b style={{ fontSize: '1rem', color: '#0f172a' }}>
                      {p.pageCount > 1 ? 'Publicación Multi-Página' : p.pages[0]?.name}
                    </b>
                  </Link>
                  {p.pageCount > 1 && (
                    <span
                      className="badge"
                      style={{
                        background: 'rgba(79, 70, 229, 0.1)',
                        color: '#4f46e5',
                        border: '1px solid rgba(79, 70, 229, 0.25)',
                        fontWeight: 700,
                        fontSize: '0.72rem',
                      }}
                    >
                      📢 {p.pageCount} Pages
                    </span>
                  )}
                </div>

                {/* LIST OF TARGET PAGES */}
                {p.pageCount > 1 && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '8px 0 6px' }}>
                    {p.pages.map((pg) => {
                      const isOk = pg.status === 'COMPLETED' || pg.status === 'PUBLISHED';
                      const isErr = pg.status.includes('FAILED');
                      return (
                        <span
                          key={pg.id}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            fontSize: '0.78rem',
                            padding: '3px 9px',
                            borderRadius: 6,
                            background: isOk ? '#f0fdf4' : isErr ? '#fef2f2' : '#f8fafc',
                            border: `1px solid ${isOk ? '#bbf7d0' : isErr ? '#fecaca' : '#e2e8f0'}`,
                            color: isOk ? '#166534' : isErr ? '#991b1b' : '#334155',
                            fontWeight: 600,
                          }}
                          title={`Estado: ${pg.status}`}
                        >
                          <span style={{ fontSize: '10px' }}>
                            {isOk ? '✓' : isErr ? '⚠️' : '🕒'}
                          </span>
                          <span>{pg.name}</span>
                          {pg.permalink && (
                            <a
                              href={pg.permalink}
                              target="_blank"
                              rel="noreferrer"
                              style={{
                                color: '#2563eb',
                                marginLeft: 2,
                                textDecoration: 'none',
                                fontWeight: 700,
                              }}
                              title="Ver en Facebook"
                              onClick={(e) => e.stopPropagation()}
                            >
                              ↗
                            </a>
                          )}
                        </span>
                      );
                    })}
                  </div>
                )}

                {/* MESSAGE PREVIEW */}
                <p
                  style={{
                    margin: '4px 0 6px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontSize: '0.88rem',
                    color: '#475569',
                  }}
                >
                  {p.message || p.mediaAsset?.originalName || 'Publicación multimedia'}
                </p>

                {/* TIMESTAMP */}
                <div
                  style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: '0.78rem' }}
                >
                  <span className="muted">
                    {p.publishedAt
                      ? `Publicada el ${new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(p.publishedAt))}`
                      : p.scheduledFor
                        ? `Programada: ${new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(p.scheduledFor))}`
                        : 'Sin fecha'}
                  </span>
                  <Link
                    href={`/posts/${p.id}`}
                    className="text-button"
                    style={{ fontWeight: 600, color: '#4f46e5' }}
                  >
                    Ver detalle completo →
                  </Link>
                </div>

                {/* ERROR ALERT & ACTION BUTTONS IF ANY PAGE FAILED */}
                {p.failedPages.length > 0 && (
                  <div style={{ marginTop: 10 }}>
                    {p.failedPages.map((failed) => (
                      <div
                        key={failed.id}
                        style={{
                          padding: '8px 12px',
                          background: '#fef2f2',
                          border: '1px solid #fecaca',
                          borderRadius: 8,
                          marginBottom: 6,
                          fontSize: '0.82rem',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 8,
                        }}
                      >
                        <span style={{ color: '#991b1b', fontWeight: 600 }}>
                          ⚠️ Fallo en <strong>{failed.facebookPage?.name}</strong>:{' '}
                          {failed.lastErrorMessage || 'Error en publicación'}
                        </span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            className="btn"
                            style={{ fontSize: '0.72rem', padding: '3px 8px' }}
                            disabled={pendingIds.includes(failed.id)}
                            onClick={(e) => handleRetry(e, failed)}
                          >
                            {pendingIds.includes(failed.id) ? 'Encolando…' : '🔄 Reintentar'}
                          </button>
                          <Link
                            className="btn secondary"
                            style={{
                              fontSize: '0.72rem',
                              padding: '3px 8px',
                              textDecoration: 'none',
                            }}
                            href="/settings/facebook"
                            onClick={(e) => e.stopPropagation()}
                          >
                            🔗 Reconectar
                          </Link>
                          <button
                            className="btn"
                            style={{
                              fontSize: '0.72rem',
                              padding: '3px 8px',
                              background: '#f3f4f6',
                              color: '#374151',
                              border: '1px solid #d1d5db',
                            }}
                            onClick={(e) => handleIgnore(e, failed.id)}
                          >
                            ✕ Ignorar
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* STATUS BADGE */}
              <div style={{ flexShrink: 0 }}>
                <span
                  className={`badge ${p.status.includes('FAILED') ? 'warn' : ''}`}
                  style={{
                    fontSize: '0.75rem',
                    padding: '4px 10px',
                    background:
                      p.status === 'COMPLETED'
                        ? '#ecfdf5'
                        : p.status.includes('FAILED')
                          ? '#fef2f2'
                          : '#eff6ff',
                    color:
                      p.status === 'COMPLETED'
                        ? '#047857'
                        : p.status.includes('FAILED')
                          ? '#b91c1c'
                          : '#1d4ed8',
                    border: `1px solid ${p.status === 'COMPLETED' ? '#a7f3d0' : p.status.includes('FAILED') ? '#fecaca' : '#bfdbfe'}`,
                    fontWeight: 700,
                  }}
                >
                  {p.pageCount > 1
                    ? p.failedPages.length > 0
                      ? `⚠️ Error (${p.failedPages.length}/${p.pageCount})`
                      : `✓ Completado (${p.pageCount} Pages)`
                    : (label[p.status] ?? p.status)}
                </span>
              </div>
            </article>
          );
        })}
      </div>

      {hasMore && (
        <div style={{ textAlign: 'center', margin: '24px 0' }}>
          <button
            type="button"
            className="btn secondary"
            disabled={loadingMore}
            onClick={loadMore}
            style={{ padding: '10px 24px', fontWeight: 600, fontSize: '0.9rem' }}
          >
            {loadingMore ? 'Cargando más publicaciones...' : 'Cargar más publicaciones'}
          </button>
        </div>
      )}

      {!groupedShown.length && !loading && !error && (
        <div className="card">Todavía no hay publicaciones aquí.</div>
      )}
    </>
  );
}
