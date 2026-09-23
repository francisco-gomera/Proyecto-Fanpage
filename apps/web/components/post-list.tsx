'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '../lib/api';

type Post = {
  id: string;
  message: string;
  status: string;
  scheduledFor?: string;
  publishedAt?: string;
  facebookPermalink?: string;
  facebookPage: { name: string };
  mediaAsset: { type: string; originalName: string };
  previewUrl?: string | null;
  lastErrorMessage?: string;
};

const label: Record<string, string> = {
  PUBLISH_FAILED: 'Publicación fallida',
  COMMENT_FAILED: 'Post publicado · comentario fallido',
  COMMENT_PENDING: 'Post publicado · comentario pendiente',
  COMPLETED: 'Completado',
  SCHEDULED: 'Programado',
  QUEUED: 'En cola',
  PROCESSING_MEDIA: 'Procesando video',
  CANCELLED: 'Cancelada / Ignorada',
};

export function PostList({ mode }: { mode: 'calendar' | 'history' }) {
  const [posts, setPosts] = useState<Post[]>([]);
  const [error, setError] = useState('');

  function loadPosts() {
    api<{ data: Post[] }>('/posts?limit=100')
      .then((x) => setPosts(x.data))
      .catch((e) => setError(e.message));
  }

  useEffect(() => {
    loadPosts();
  }, []);

  async function handleIgnore(e: React.MouseEvent, postId: string) {
    e.preventDefault();
    e.stopPropagation();
    try {
      await api(`/posts/${postId}/ignore`, { method: 'POST' });
      loadPosts();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Error al ignorar la publicación');
    }
  }

  async function handleRetry(e: React.MouseEvent, postId: string) {
    e.preventDefault();
    e.stopPropagation();
    try {
      await api(`/posts/${postId}/retry-publish`, { method: 'POST' });
      loadPosts();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Error al reintentar la publicación');
    }
  }

  const shown =
    mode === 'history'
      ? posts.filter((p) => ['COMPLETED', 'PUBLISH_FAILED', 'COMMENT_FAILED'].includes(p.status))
      : posts;

  return (
    <>
      {error && <div className="error">{error}</div>}
      <div className="list">
        {shown.map((p) => (
          <Link className="row" href={`/posts/${p.id}`} key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            {p.previewUrl ? (
              <div style={{ position: 'relative', width: 64, height: 64, flexShrink: 0, borderRadius: 8, overflow: 'hidden', backgroundColor: 'var(--panel-2, #18191a)', border: '1px solid var(--border)' }}>
                <img
                  src={p.previewUrl}
                  alt="Miniatura"
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
                {p.mediaAsset?.type === 'VIDEO' && (
                  <span style={{ position: 'absolute', bottom: 2, right: 2, backgroundColor: 'rgba(0,0,0,0.75)', color: '#fff', fontSize: '0.65rem', padding: '1px 4px', borderRadius: 3 }}>
                    ▶
                  </span>
                )}
              </div>
            ) : null}
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{p.facebookPage.name}</b>
              <p style={{ margin: '6px 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.message || p.mediaAsset.originalName}</p>
              <span className="muted">
                {p.scheduledFor
                  ? new Intl.DateTimeFormat('es', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }).format(new Date(p.scheduledFor))
                  : 'Sin fecha'}
              </span>
              {p.lastErrorMessage && <div className="error" style={{ marginTop: 4 }}>{p.lastErrorMessage}</div>}

              {/* ACTION BUTTONS IF FAILED */}
              {p.status.includes('FAILED') && (
                <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
                  <button
                    className="btn"
                    style={{ fontSize: '0.75rem', padding: '4px 10px' }}
                    onClick={(e) => handleRetry(e, p.id)}
                  >
                    🔄 Reintentar
                  </button>
                  <Link
                    className="btn secondary"
                    style={{ fontSize: '0.75rem', padding: '4px 10px', textDecoration: 'none' }}
                    href="/facebook/pages"
                    onClick={(e) => e.stopPropagation()}
                  >
                    🔗 Reconectar
                  </Link>
                  <button
                    className="btn"
                    style={{ fontSize: '0.75rem', padding: '4px 10px', background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db' }}
                    onClick={(e) => handleIgnore(e, p.id)}
                  >
                    ✕ Ignorar
                  </button>
                </div>
              )}
            </div>
            <span className={`badge ${p.status.includes('FAILED') ? 'warn' : ''}`}>
              {label[p.status] ?? p.status}
            </span>
          </Link>
        ))}
      </div>
      {!shown.length && !error && <div className="card">Todavía no hay publicaciones aquí.</div>}
    </>
  );
}
