'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { AppShell } from '../../../components/app-shell';
import { api } from '../../../lib/api';

export default function Detail() {
  const { id } = useParams<{ id: string }>();
  const [post, setPost] = useState<any>();
  const [error, setError] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  async function load() {
    try {
      setPost(await api(`/posts/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al cargar la publicación');
    }
  }

  useEffect(() => {
    void load();
  }, [id]);

  async function action(name: string, body?: unknown) {
    try {
      setActionNotice('');
      await api(`/posts/${id}/${name}`, {
        method: 'POST',
        body: body ? JSON.stringify(body) : undefined,
      });
      if (name === 'cancel') {
        window.location.href = '/calendar';
        return;
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al ejecutar la acción');
    }
  }

  async function actionOnPost(targetPostId: string, name: string) {
    try {
      setActionNotice('');
      await api(`/posts/${targetPostId}/${name}`, {
        method: 'POST',
      });
      if (name === 'ignore') {
        setActionNotice('Se ignoró el error para esta Page. Ya no se contará como fallo.');
      } else if (name === 'retry-publish') {
        setActionNotice('Reintento de publicación encolado.');
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al procesar la acción');
    }
  }

  // Identify failed pages in this multi-page post or single post
  const failedPosts = (post?.relatedPosts && post.relatedPosts.length > 0)
    ? post.relatedPosts.filter((p: any) => ['PUBLISH_FAILED', 'COMMENT_FAILED'].includes(p.status))
    : (post && ['PUBLISH_FAILED', 'COMMENT_FAILED'].includes(post.status) ? [post] : []);

  return (
    <AppShell>
      <div className="topline">
        <div>
          <div className="eyebrow">Detalle</div>
          <h1 className="title">Publicación</h1>
        </div>
        <div className="actions">
          <Link href="/calendar" className="btn secondary">
            ← Volver al calendario
          </Link>
        </div>
      </div>

      {error && <div className="error">{error}</div>}
      {actionNotice && (
        <div className="card" style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#166534', marginBottom: 16 }}>
          {actionNotice}
        </div>
      )}

      {/* ERROR ALERT BOX WITH RETRY, RECONNECT, IGNORE */}
      {failedPosts.length > 0 && (
        <div className="card" style={{ border: '1px solid #fca5a5', background: '#fef2f2', marginBottom: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
            <span style={{ fontSize: '1.6rem' }}>⚠️</span>
            <div>
              <h3 style={{ margin: 0, color: '#991b1b', fontSize: '1.1rem' }}>
                Error en la subida / publicación ({failedPosts.length} {failedPosts.length === 1 ? 'Page con error' : 'Pages con error'})
              </h3>
              <p style={{ margin: 0, fontSize: '0.88rem', color: '#b91c1c' }}>
                El video se conserva temporalmente en Cloudflare R2 hasta que todas las Pages se publiquen o se ignoren los errores.
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {failedPosts.map((failed: any) => (
              <div
                key={failed.id}
                style={{
                  padding: 14,
                  background: '#ffffff',
                  borderRadius: 10,
                  border: '1px solid #fecaca',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {failed.facebookPage.pictureUrl ? (
                      <img
                        src={failed.facebookPage.pictureUrl}
                        alt=""
                        style={{ width: 32, height: 32, borderRadius: '50%' }}
                      />
                    ) : null}
                    <div>
                      <strong style={{ color: '#111827' }}>{failed.facebookPage.name}</strong>
                      <div style={{ fontSize: '0.78rem', color: '#6b7280' }}>ID: {failed.id}</div>
                    </div>
                    <span className="badge warn" style={{ fontSize: '0.75rem', padding: '3px 8px' }}>
                      {failed.status}
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      className="btn"
                      style={{ fontSize: '0.85rem', padding: '6px 14px' }}
                      onClick={() => actionOnPost(failed.id, 'retry-publish')}
                      title="Reintentar publicar en esta Page"
                    >
                      🔄 Reintentar
                    </button>
                    <a
                      className="btn secondary"
                      style={{ fontSize: '0.85rem', padding: '6px 14px', textDecoration: 'none' }}
                      href="/facebook/pages"
                      title="Revisar conexión y permisos de la página"
                    >
                      🔗 Reconectar página
                    </a>
                    <button
                      className="btn"
                      style={{
                        fontSize: '0.85rem',
                        padding: '6px 14px',
                        background: '#f3f4f6',
                        color: '#374151',
                        border: '1px solid #d1d5db',
                      }}
                      onClick={() => actionOnPost(failed.id, 'ignore')}
                      title="Ignorar error, quitar de la lista de subida y permitir limpieza de R2 si el resto se publicó"
                    >
                      ✕ Ignorar
                    </button>
                  </div>
                </div>

                {failed.lastErrorMessage && (
                  <div style={{ fontSize: '0.85rem', color: '#dc2626', background: '#fff5f5', padding: '8px 12px', borderRadius: 6, borderLeft: '3px solid #ef4444' }}>
                    <b>Detalle del error:</b> {failed.lastErrorMessage}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {post && (
        <div className="composer">
          <section className="card">
            <span className={`badge ${post.status.includes('FAILED') ? 'warn' : ''}`}>
              {post.status}
            </span>

            {post.previewUrl && (
              <div
                style={{
                  marginTop: 18,
                  marginBottom: 20,
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center',
                  background: 'rgba(15, 23, 42, 0.03)',
                  borderRadius: 14,
                  border: '1px solid var(--border)',
                  padding: '12px',
                  overflow: 'hidden',
                }}
              >
                <img
                  src={post.previewUrl}
                  alt="Vista previa"
                  style={{
                    display: 'block',
                    maxHeight: '580px',
                    maxWidth: '100%',
                    width: 'auto',
                    height: 'auto',
                    borderRadius: 10,
                    objectFit: 'contain',
                    boxShadow: '0 8px 30px rgba(0, 0, 0, 0.12)',
                  }}
                />
              </div>
            )}

            <h2>{post.facebookPage.name}</h2>
            <p style={{ whiteSpace: 'pre-wrap' }}>{post.message || 'Sin texto principal'}</p>

            {post.firstComment && (
              <div style={{ borderLeft: '3px solid var(--primary)', paddingLeft: 14, marginTop: 16 }}>
                <b>Primer comentario como Page</b>
                <p>{post.firstComment}</p>
              </div>
            )}

            <div className="actions" style={{ marginTop: 24 }}>
              {post.status === 'PUBLISH_FAILED' && (
                <>
                  <button className="btn" onClick={() => action('retry-publish')}>
                    Reintentar publicación
                  </button>
                  <a className="btn secondary" href="/facebook/pages">
                    Reconectar página
                  </a>
                  <button className="btn" style={{ background: '#f3f4f6', color: '#374151' }} onClick={() => action('ignore')}>
                    Ignorar
                  </button>
                </>
              )}
              {post.status === 'COMMENT_FAILED' && (
                <button className="btn" onClick={() => action('retry-comment')}>
                  Reintentar comentario
                </button>
              )}
              {['DRAFT', 'SCHEDULED', 'QUEUED'].includes(post.status) && (
                <button
                  className="btn danger"
                  onClick={() => {
                    const msg = post.relatedPosts?.length > 1
                      ? '¿Estás seguro de cancelar esta publicación programada para todas las Pages? Se eliminarán permanentemente el video y la miniatura de Cloudflare R2, y se borrará el registro de la publicación del calendario.'
                      : '¿Estás seguro de cancelar esta publicación programada? Se eliminarán permanentemente el video y la miniatura de Cloudflare R2, y se borrará el registro de la publicación del calendario.';
                    if (window.confirm(msg)) {
                      action('cancel', { cancelAll: true });
                    }
                  }}
                >
                  Cancelar publicación programada
                </button>
              )}
              {post.facebookPermalink && (
                <a className="btn secondary" href={post.facebookPermalink} target="_blank">
                  Ver en Facebook ↗
                </a>
              )}
            </div>

            {/* RELATED POSTS LIST (IF POSTED TO MULTIPLE PAGES) */}
            {post.relatedPosts && post.relatedPosts.length > 1 && (
              <div style={{ marginTop: 28, paddingTop: 20, borderTop: '1px solid var(--border)' }}>
                <h3 style={{ fontSize: '1rem', marginBottom: 12 }}>
                  Pages en esta publicación ({post.relatedPosts.length})
                </h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {post.relatedPosts.map((rel: any) => (
                    <div
                      key={rel.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '10px 14px',
                        background: 'var(--panel-2, #f8fafc)',
                        borderRadius: 8,
                        border: '1px solid var(--border, #e2e8f0)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        {rel.facebookPage.pictureUrl ? (
                          <img
                            src={rel.facebookPage.pictureUrl}
                            alt=""
                            style={{ width: 30, height: 30, borderRadius: '50%' }}
                          />
                        ) : null}
                        <div>
                          <strong>{rel.facebookPage.name}</strong>
                          {rel.id === post.id && (
                            <span style={{ fontSize: '0.75rem', color: 'var(--muted)', marginLeft: 6 }}>
                              (viendo actualmente)
                            </span>
                          )}
                          {rel.status === 'COMPLETED' && rel.facebookPermalink && (
                            <div>
                              <a href={rel.facebookPermalink} target="_blank" style={{ fontSize: '0.8rem', color: '#2563eb' }}>
                                Ver en Facebook ↗
                              </a>
                            </div>
                          )}
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {rel.id !== post.id && (
                          <Link href={`/posts/${rel.id}`} style={{ fontSize: '0.8rem', color: '#2563eb' }}>
                            Abrir
                          </Link>
                        )}
                        <span className={`badge ${rel.status.includes('FAILED') ? 'warn' : ''}`}>
                          {rel.status}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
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
            {post.status === 'CANCELLED' && (
              <div style={{ marginTop: 16, padding: 14, borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: '0.88rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, fontWeight: 700 }}>
                  <span>🚫</span>
                  <span>Publicación programada cancelada</span>
                </div>
                <p style={{ margin: 0, fontSize: '0.82rem', color: '#b91c1c', lineHeight: 1.4 }}>
                  Tanto el archivo de video como la imagen miniatura fueron eliminados permanentemente de Cloudflare R2 para no consumir almacenamiento.
                </p>
              </div>
            )}


          </aside>
        </div>
      )}
    </AppShell>
  );
}
