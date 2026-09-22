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
};
export function PostList({ mode }: { mode: 'calendar' | 'history' }) {
  const [posts, setPosts] = useState<Post[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ data: Post[] }>('/posts?limit=100')
      .then((x) => setPosts(x.data))
      .catch((e) => setError(e.message));
  }, []);
  const shown =
    mode === 'history'
      ? posts.filter((p) => ['COMPLETED', 'PUBLISH_FAILED', 'COMMENT_FAILED'].includes(p.status))
      : posts;
  return (
    <>
      {error && <div className="error">{error}</div>}
      <div className="list">
        {shown.map((p) => (
          <Link className="row" href={`/posts/${p.id}`} key={p.id}>
            <div>
              <b>{p.facebookPage.name}</b>
              <p style={{ margin: '6px 0' }}>{p.message || p.mediaAsset.originalName}</p>
              <span className="muted">
                {p.scheduledFor
                  ? new Intl.DateTimeFormat('es', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }).format(new Date(p.scheduledFor))
                  : 'Sin fecha'}
              </span>
              {p.lastErrorMessage && <div className="error">{p.lastErrorMessage}</div>}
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
