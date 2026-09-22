'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { AppShell } from '../../../components/app-shell';
import { api } from '../../../lib/api';
export default function Detail() {
  const { id } = useParams<{ id: string }>();
  const [post, setPost] = useState<any>();
  const [error, setError] = useState('');
  async function load() {
    try {
      setPost(await api(`/posts/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error');
    }
  }
  useEffect(() => {
    void load();
  }, [id]);
  async function action(name: string, body?: unknown) {
    try {
      await api(`/posts/${id}/${name}`, {
        method: 'POST',
        body: body ? JSON.stringify(body) : undefined,
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error');
    }
  }
  return (
    <AppShell>
      <div className="topline">
        <div>
          <div className="eyebrow">Detalle</div>
          <h1 className="title">Publicación</h1>
        </div>
      </div>
      {error && <div className="error">{error}</div>}
      {post && (
        <div className="composer">
          <section className="card">
            <span className={`badge ${post.status.includes('FAILED') ? 'warn' : ''}`}>
              {post.status}
            </span>
            <h2>{post.facebookPage.name}</h2>
            <p style={{ whiteSpace: 'pre-wrap' }}>{post.message || 'Sin texto principal'}</p>
            {post.firstComment && (
              <div style={{ borderLeft: '3px solid var(--green)', paddingLeft: 14 }}>
                <b>Primer comentario como Page</b>
                <p>{post.firstComment}</p>
              </div>
            )}
            <div className="actions" style={{ marginTop: 24 }}>
              {post.status === 'PUBLISH_FAILED' && (
                <button className="btn" onClick={() => action('retry-publish')}>
                  Reintentar publicación
                </button>
              )}
              {post.status === 'COMMENT_FAILED' && (
                <button className="btn" onClick={() => action('retry-comment')}>
                  Reintentar comentario
                </button>
              )}
              {['DRAFT', 'SCHEDULED', 'QUEUED'].includes(post.status) && (
                <button className="btn danger" onClick={() => action('cancel')}>
                  Cancelar
                </button>
              )}
              {post.facebookPermalink && (
                <a className="btn secondary" href={post.facebookPermalink} target="_blank">
                  Ver en Facebook
                </a>
              )}
            </div>
          </section>
          <aside className="card">
            <h3>Seguimiento</h3>
            <p className="muted">Programada</p>
            <p>
              {post.scheduledFor ? new Date(post.scheduledFor).toLocaleString() : '—'} ·{' '}
              {post.timezone}
            </p>
            <p className="muted">Publicada</p>
            <p>{post.publishedAt ? new Date(post.publishedAt).toLocaleString() : '—'}</p>
            <p className="muted">Comentario publicado</p>
            <p>
              {post.commentPublishedAt ? new Date(post.commentPublishedAt).toLocaleString() : '—'}
            </p>
            {post.lastErrorMessage && <div className="error">{post.lastErrorMessage}</div>}
          </aside>
        </div>
      )}
    </AppShell>
  );
}
