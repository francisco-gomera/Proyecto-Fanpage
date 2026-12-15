'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { formatFacebookPagePostId } from '@fanpage/contracts';
import { AppShell } from '../../../components/app-shell';
import { CommentsPanel } from '../../../components/comments-panel';
import { api } from '../../../lib/api';
import { FacebookExternalLink } from '../../../components/facebook-external-link';

function isActivePost(p: any): boolean {
  if (!p) return false;
  const activeStatuses = [
    'WAITING_MEDIA',
    'QUEUED',
    'PUBLISHING',
    'PUBLISH_UNKNOWN',
    'PROCESSING_MEDIA',
    'COMMENT_PENDING',
  ];
  if (activeStatuses.includes(p.status)) return true;
  if (p.relatedPosts && Array.isArray(p.relatedPosts)) {
    return p.relatedPosts.some((rel: any) => activeStatuses.includes(rel.status));
  }
  return false;
}

export default function Detail() {
  const { id } = useParams<{ id: string }>();
  const [post, setPost] = useState<any>();
  const [error, setError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const [pendingIds, setPendingIds] = useState<string[]>([]);
  const [showRetryAllModal, setShowRetryAllModal] = useState(false);
  const [showIgnoreAllModal, setShowIgnoreAllModal] = useState(false);
  const [isBulkOperating, setIsBulkOperating] = useState(false);
  const [activeCommentPostId, setActiveCommentPostId] = useState<string>('');

  async function load() {
    try {
      const data = await api(`/posts/${id}`);
      setPost(data);
      return data;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al cargar la publicación');
      return null;
    }
  }

  useEffect(() => {
    void load();
  }, [id]);

  // Robust polling loop while post or any related post is in active state (FASE 36 & 37)
  useEffect(() => {
    let cancelled = false;
    let timer: NodeJS.Timeout;
    const startedAt = Date.now();

    const poll = async () => {
      if (cancelled) return;
      const fresh = await load();
      if (cancelled || !isActivePost(fresh)) return;
      const delay = Date.now() - startedAt < 60_000 ? 4000 : 12000;
      timer = setTimeout(poll, delay);
    };

    timer = setTimeout(poll, 4000);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id]);

  async function action(name: string, body?: unknown) {
    if (isBulkOperating || pendingIds.includes(id)) return;
    setPendingIds((ids) => [...ids, id]);
    setError('');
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
      await load();
    } finally {
      setPendingIds((ids) => ids.filter((value) => value !== id));
    }
  }

  async function actionOnPost(targetPostId: string, name: string) {
    if (isBulkOperating || pendingIds.includes(targetPostId)) return;
    setPendingIds((ids) => [...ids, targetPostId]);
    setError('');
    try {
      setActionNotice('');
      await api(`/posts/${targetPostId}/${name}`, {
        method: 'POST',
      });
      if (name === 'ignore') {
        setActionNotice('Se ignoró el error para esta Page. Ya no se contará como fallo.');
      } else if (name === 'retry-publish') {
        setActionNotice('Reintento de publicación encolado.');
      } else if (name === 'retry-comment') {
        setActionNotice('Reintento del comentario encolado. La publicación ya está en Facebook.');
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al procesar la acción');
      await load();
    } finally {
      setPendingIds((ids) => ids.filter((value) => value !== targetPostId));
    }
  }

  // Identify failed pages in this multi-page post or single post (excluding ignored ones)
  const failedPosts =
    post?.relatedPosts && post.relatedPosts.length > 0
      ? post.relatedPosts.filter(
          (p: any) =>
            ['PUBLISH_FAILED', 'COMMENT_FAILED'].includes(p.status) &&
            (p.failureResolution ?? 'NONE') === 'NONE',
        )
      : post &&
          ['PUBLISH_FAILED', 'COMMENT_FAILED'].includes(post.status) &&
          (post.failureResolution ?? 'NONE') === 'NONE'
        ? [post]
        : [];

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

      {/* META VIDEO SLOW BANNER */}
      {post?.lastErrorCode === 'META_VIDEO_PROCESSING_SLOW' && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 8,
            background: '#eff6ff',
            color: '#1e40af',
            border: '1px solid #bfdbfe',
            marginBottom: 16,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <span style={{ fontSize: '1.2rem' }}>ℹ️</span>
          <div>
            <strong>Facebook está tardando más de lo habitual en procesar el vídeo.</strong>
            <p style={{ margin: '4px 0 0 0', fontSize: '0.875rem' }}>
              El archivo ya fue transferido a Facebook y sus servidores lo están codificando. El
              sistema continúa verificando automáticamente el estado.
            </p>
          </div>
        </div>
      )}

      {post?.status === 'PUBLISH_UNKNOWN' && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 8,
            background: '#fef3c7',
            color: '#92400e',
            border: '1px solid #fde68a',
            marginBottom: 16,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <span>⏳</span>
          <div>
            <strong>Verificando publicación con Meta</strong>
            <p style={{ margin: '4px 0 0 0', fontSize: '0.875rem' }}>
              La conexión con Meta se interrumpió durante el envío. El sistema está reconciliando el
              estado con Facebook para evitar publicaciones duplicadas.
            </p>
          </div>
        </div>
      )}
      {actionNotice && (
        <div
          className="card"
          style={{
            background: '#f0fdf4',
            border: '1px solid #bbf7d0',
            color: '#166534',
            marginBottom: 16,
          }}
        >
          {actionNotice}
        </div>
      )}

      {showRetryAllModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
        >
          <div
            className="card"
            style={{
              maxWidth: 480,
              width: '90%',
              background: '#fff',
              padding: 24,
              borderRadius: 12,
            }}
          >
            <h3 style={{ marginTop: 0 }}>
              Reintentar {failedPosts.length}{' '}
              {failedPosts.length === 1 ? 'publicación' : 'publicaciones'}
            </h3>
            <p style={{ color: '#4b5563', fontSize: '0.9rem', lineHeight: 1.5 }}>
              Se reintentarán todas las publicaciones y comentarios fallidos que sean seguros.
              <br />
              <br />
              <b>Nota de seguridad:</b> Si algún comentario tiene un fallo de escritura ambigua, se
              omitirá automáticamente para evitar duplicar el comentario en Facebook.
            </p>
            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 10,
                marginTop: 20,
              }}
            >
              <button
                className="btn secondary"
                onClick={() => setShowRetryAllModal(false)}
                disabled={isBulkOperating}
              >
                Cancelar
              </button>
              <button
                className="btn"
                disabled={isBulkOperating}
                onClick={async () => {
                  setIsBulkOperating(true);
                  setError('');
                  try {
                    const res: any = await api(`/posts/${id}/retry-all`, { method: 'POST' });
                    setShowRetryAllModal(false);
                    const parts: string[] = [];
                    if (res.retriedPublish > 0)
                      parts.push(`${res.retriedPublish} publicaciones encoladas`);
                    if (res.retriedComments > 0)
                      parts.push(`${res.retriedComments} comentarios encolados`);
                    if (res.waitingForMedia > 0)
                      parts.push(`${res.waitingForMedia} esperando media`);
                    if (res.skipped?.length > 0)
                      parts.push(`${res.skipped.length} omitidas por seguridad`);
                    setActionNotice(
                      `Reintento masivo ejecutado: ${parts.length > 0 ? parts.join(', ') : 'sin operaciones pendientes'}.`,
                    );
                    await load();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : 'Error al reintentar todo');
                  } finally {
                    setIsBulkOperating(false);
                  }
                }}
              >
                {isBulkOperating ? 'Reintentando...' : `Reintentar ${failedPosts.length}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {showIgnoreAllModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
        >
          <div
            className="card"
            style={{
              maxWidth: 480,
              width: '90%',
              background: '#fff',
              padding: 24,
              borderRadius: 12,
            }}
          >
            <h3 style={{ marginTop: 0, color: '#991b1b' }}>Ignorar {failedPosts.length} errores</h3>
            <p style={{ color: '#4b5563', fontSize: '0.9rem', lineHeight: 1.5 }}>
              Los posts que ya existen en Facebook <b>NO</b> serán eliminados.
              <br />
              <br />
              Los errores quedarán registrados en el historial como fallos resueltos, pero dejarán
              de bloquear la limpieza del archivo en Cloudflare R2.
            </p>
            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 10,
                marginTop: 20,
              }}
            >
              <button
                className="btn secondary"
                onClick={() => setShowIgnoreAllModal(false)}
                disabled={isBulkOperating}
              >
                Cancelar
              </button>
              <button
                className="btn danger"
                disabled={isBulkOperating}
                onClick={async () => {
                  setIsBulkOperating(true);
                  setError('');
                  try {
                    const res: any = await api(`/posts/${id}/ignore-all`, { method: 'POST' });
                    setShowIgnoreAllModal(false);
                    setActionNotice(
                      `Se ignoraron ${res.ignoredCount} errores. Ya no bloquean la limpieza del archivo.`,
                    );
                    await load();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : 'Error al ignorar todo');
                  } finally {
                    setIsBulkOperating(false);
                  }
                }}
              >
                {isBulkOperating ? 'Ignorando...' : 'Ignorar errores'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ERROR ALERT BOX WITH RETRY, RECONNECT, IGNORE */}
      {failedPosts.length > 0 && (
        <div
          className="card"
          style={{ border: '1px solid #fca5a5', background: '#fef2f2', marginBottom: 20 }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              marginBottom: 14,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ fontSize: '1.6rem' }}>⚠️</span>
              <div>
                <h3 style={{ margin: 0, color: '#991b1b', fontSize: '1.1rem' }}>
                  {failedPosts.length}{' '}
                  {failedPosts.length === 1 ? 'Page requiere atención' : 'Pages requieren atención'}
                </h3>
                <p style={{ margin: 0, fontSize: '0.88rem', color: '#b91c1c' }}>
                  El video se conserva temporalmente en Cloudflare R2 hasta que todas las Pages se
                  publiquen o se ignoren los errores.
                </p>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                className="btn"
                style={{ background: '#dc2626', color: '#ffffff' }}
                disabled={isBulkOperating || pendingIds.length > 0}
                onClick={() => setShowRetryAllModal(true)}
              >
                {isBulkOperating ? 'Procesando...' : 'Reintentar todo'}
              </button>
              <button
                className="btn secondary"
                style={{ background: '#f3f4f6', color: '#374151', borderColor: '#d1d5db' }}
                disabled={isBulkOperating || pendingIds.length > 0}
                onClick={() => setShowIgnoreAllModal(true)}
              >
                {isBulkOperating ? 'Procesando...' : 'Ignorar todo'}
              </button>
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
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 10,
                  }}
                >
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
                    <span
                      className="badge warn"
                      style={{ fontSize: '0.75rem', padding: '3px 8px' }}
                    >
                      {failed.status === 'COMMENT_FAILED'
                        ? 'Publicado · comentario fallido'
                        : 'Publicación fallida'}
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      className="btn"
                      style={{ fontSize: '0.85rem', padding: '6px 14px' }}
                      disabled={pendingIds.includes(failed.id)}
                      onClick={() =>
                        actionOnPost(
                          failed.id,
                          failed.status === 'COMMENT_FAILED' ? 'retry-comment' : 'retry-publish',
                        )
                      }
                      title={
                        failed.status === 'COMMENT_FAILED'
                          ? 'Reintentar sólo el comentario'
                          : 'Reintentar publicar en esta Page'
                      }
                    >
                      {failed.status === 'COMMENT_FAILED'
                        ? 'Reintentar comentario'
                        : 'Reintentar publicación'}
                    </button>
                    <a
                      className="btn secondary"
                      style={{ fontSize: '0.85rem', padding: '6px 14px', textDecoration: 'none' }}
                      href="/settings/facebook"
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
                  <div
                    style={{
                      fontSize: '0.85rem',
                      color: '#dc2626',
                      background: '#fff5f5',
                      padding: '8px 12px',
                      borderRadius: 6,
                      borderLeft: '3px solid #ef4444',
                    }}
                  >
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
            <span
              className={`badge ${post.status.includes('FAILED') ? 'warn' : post.status === 'WAITING_MEDIA' ? 'info' : ''}`}
            >
              {post.status === 'WAITING_MEDIA' ? 'Preparando archivo...' : post.status}
            </span>

            {/* Visual Timeline (Section 45) */}
            <div
              style={{
                marginTop: 16,
                marginBottom: 20,
                padding: '14px 18px',
                background: '#f8fafc',
                borderRadius: 12,
                border: '1px solid #e2e8f0',
              }}
            >
              <div
                style={{
                  fontSize: '0.82rem',
                  fontWeight: 700,
                  color: '#475569',
                  marginBottom: 10,
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                }}
              >
                Progreso de la publicación
              </div>
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  fontSize: '0.88rem',
                }}
              >
                {/* 1. Archivo subido */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    color: '#166534',
                    fontWeight: 600,
                  }}
                >
                  <span>✓</span>
                  <span>Archivo subido</span>
                </div>

                {/* 2. Procesando vídeo (if video) */}
                {post.mediaAsset?.type === 'VIDEO' && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      color:
                        post.mediaAsset?.status === 'VALIDATED' || post.status !== 'WAITING_MEDIA'
                          ? '#166534'
                          : post.mediaAsset?.status === 'FAILED'
                            ? '#dc2626'
                            : '#2563eb',
                      fontWeight: post.status === 'WAITING_MEDIA' ? 700 : 500,
                    }}
                  >
                    <span>
                      {post.mediaAsset?.status === 'VALIDATED' || post.status !== 'WAITING_MEDIA'
                        ? '✓'
                        : post.mediaAsset?.status === 'FAILED'
                          ? '✗'
                          : '●'}
                    </span>
                    <span>Procesando vídeo</span>
                  </div>
                )}

                {/* 3. Preparando publicación */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    color: ['PUBLISHING', 'PROCESSING_MEDIA', 'PUBLISHED', 'COMPLETED'].includes(
                      post.status,
                    )
                      ? '#166534'
                      : post.status === 'QUEUED'
                        ? '#2563eb'
                        : '#64748b',
                    fontWeight: post.status === 'QUEUED' ? 700 : 500,
                  }}
                >
                  <span>
                    {['PUBLISHING', 'PROCESSING_MEDIA', 'PUBLISHED', 'COMPLETED'].includes(
                      post.status,
                    )
                      ? '✓'
                      : post.status === 'QUEUED'
                        ? '●'
                        : '○'}
                  </span>
                  <span>Preparando publicación</span>
                </div>

                {/* 4. Enviando a Facebook */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    color: ['PROCESSING_MEDIA', 'PUBLISHED', 'COMPLETED'].includes(post.status)
                      ? '#166534'
                      : post.status === 'PUBLISHING'
                        ? '#2563eb'
                        : post.status === 'PUBLISH_UNKNOWN'
                          ? '#d97706'
                          : post.status === 'PUBLISH_FAILED'
                            ? '#dc2626'
                            : '#64748b',
                    fontWeight: ['PUBLISHING', 'PUBLISH_UNKNOWN'].includes(post.status) ? 700 : 500,
                  }}
                >
                  <span>
                    {['PROCESSING_MEDIA', 'PUBLISHED', 'COMPLETED'].includes(post.status)
                      ? '✓'
                      : post.status === 'PUBLISHING'
                        ? '●'
                        : post.status === 'PUBLISH_UNKNOWN'
                          ? '⏳'
                          : post.status === 'PUBLISH_FAILED'
                            ? '✗'
                            : '○'}
                  </span>
                  <span>Enviando a Facebook</span>
                </div>

                {/* 5. Facebook procesando vídeo (if video) */}
                {post.mediaAsset?.type === 'VIDEO' && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      color: ['PUBLISHED', 'COMPLETED'].includes(post.status)
                        ? '#166534'
                        : post.status === 'PROCESSING_MEDIA'
                          ? '#2563eb'
                          : '#64748b',
                      fontWeight: post.status === 'PROCESSING_MEDIA' ? 700 : 500,
                    }}
                  >
                    <span>
                      {['PUBLISHED', 'COMPLETED'].includes(post.status)
                        ? '✓'
                        : post.status === 'PROCESSING_MEDIA'
                          ? '●'
                          : '○'}
                    </span>
                    <span>Facebook procesando vídeo</span>
                  </div>
                )}

                {/* 6. Publicado */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    color: ['PUBLISHED', 'COMPLETED'].includes(post.status) ? '#166534' : '#64748b',
                    fontWeight: post.status === 'PUBLISHED' ? 700 : 500,
                  }}
                >
                  <span>{['PUBLISHED', 'COMPLETED'].includes(post.status) ? '✓' : '○'}</span>
                  <span>Publicado</span>
                </div>

                {/* 7. Primer comentario (if configured) */}
                {post.firstComment && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      color:
                        post.status === 'COMPLETED'
                          ? '#166534'
                          : post.status === 'COMMENT_PENDING'
                            ? '#2563eb'
                            : post.status === 'COMMENT_FAILED'
                              ? '#dc2626'
                              : '#64748b',
                      fontWeight: post.status === 'COMMENT_PENDING' ? 700 : 500,
                    }}
                  >
                    <span>
                      {post.status === 'COMPLETED'
                        ? '✓'
                        : post.status === 'COMMENT_PENDING'
                          ? '●'
                          : post.status === 'COMMENT_FAILED'
                            ? '✗'
                            : '○'}
                    </span>
                    <span>Primer comentario como Page</span>
                  </div>
                )}
              </div>
            </div>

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
                  decoding="async"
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
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                />
              </div>
            )}

            <h2>{post.facebookPage.name}</h2>
            <p style={{ whiteSpace: 'pre-wrap' }}>{post.message || 'Sin texto principal'}</p>

            {post.firstComment && (
              <div
                style={{ borderLeft: '3px solid var(--primary)', paddingLeft: 14, marginTop: 16 }}
              >
                <b>Primer comentario como Page</b>
                <p>{post.firstComment}</p>
              </div>
            )}

            <div className="actions" style={{ marginTop: 24 }}>
              {post.status === 'PUBLISH_FAILED' && (
                <>
                  <button
                    className="btn"
                    disabled={pendingIds.includes(id)}
                    onClick={() => action('retry-publish')}
                  >
                    Reintentar publicación
                  </button>
                  <a className="btn secondary" href="/settings/facebook">
                    Reconectar página
                  </a>
                  <button
                    className="btn"
                    style={{ background: '#f3f4f6', color: '#374151' }}
                    onClick={() => action('ignore')}
                  >
                    Ignorar
                  </button>
                </>
              )}
              {post.status === 'COMMENT_FAILED' && (
                <button
                  className="btn"
                  disabled={pendingIds.includes(id)}
                  onClick={() => action('retry-comment')}
                >
                  Reintentar comentario
                </button>
              )}
              {['DRAFT', 'SCHEDULED', 'QUEUED', 'WAITING_MEDIA'].includes(post.status) && (
                <button
                  className="btn danger"
                  onClick={() => {
                    const msg =
                      post.relatedPosts?.length > 1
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
                <FacebookExternalLink url={post.facebookPermalink} className="btn secondary" />
              )}
            </div>

            {/* LISTADO DE PAGINAS VINCULADAS (SINGLE O MULTI-PAGE) */}
            {(() => {
              const pagesList =
                post.relatedPosts && post.relatedPosts.length > 0 ? post.relatedPosts : [post];
              const isMulti = pagesList.length > 1;

              return (
                <div
                  style={{
                    marginTop: 28,
                    paddingTop: 22,
                    borderTop: '1px solid var(--border)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: 14,
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <div>
                      <h3
                        style={{
                          fontSize: '1.05rem',
                          fontWeight: 800,
                          margin: 0,
                          color: 'var(--ink)',
                        }}
                      >
                        {isMulti
                          ? `Páginas vinculadas (${pagesList.length} Facebook Pages)`
                          : 'Página de publicación'}
                      </h3>
                      <p style={{ margin: '3px 0 0', fontSize: '0.82rem', color: 'var(--muted)' }}>
                        {isMulti
                          ? 'Esta publicación está enlazada y distribuida en las siguientes páginas:'
                          : 'Página de Facebook asignada a esta publicación:'}
                      </p>
                    </div>
                    {isMulti && (
                      <span
                        className="badge"
                        style={{
                          background: 'rgba(79, 70, 229, 0.12)',
                          color: '#4f46e5',
                          border: '1px solid rgba(79, 70, 229, 0.25)',
                          fontWeight: 700,
                        }}
                      >
                        📢 Multi-Página (${pagesList.length})
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {pagesList.map((rel: any) => {
                      const isCurrent = rel.id === post.id;
                      const hasError = rel.status.includes('FAILED');
                      const isDone = rel.status === 'COMPLETED' || rel.status === 'PUBLISHED';
                      const isSched = [
                        'SCHEDULED',
                        'QUEUED',
                        'WAITING_MEDIA',
                        'PUBLISHING',
                      ].includes(rel.status);

                      return (
                        <div
                          key={rel.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '12px 16px',
                            background: isCurrent ? '#f5f7ff' : 'var(--panel-2, #f8fafc)',
                            borderRadius: 10,
                            border: isCurrent
                              ? '1.5px solid #818cf8'
                              : '1px solid var(--border, #e2e8f0)',
                            transition: 'all 0.15s ease',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                            {rel.facebookPage?.pictureUrl ? (
                              <img
                                src={rel.facebookPage.pictureUrl}
                                alt=""
                                style={{
                                  width: 36,
                                  height: 36,
                                  borderRadius: '50%',
                                  border: '1.5px solid rgba(79, 70, 229, 0.2)',
                                  objectFit: 'cover',
                                }}
                              />
                            ) : (
                              <div
                                style={{
                                  width: 36,
                                  height: 36,
                                  borderRadius: '50%',
                                  background: '#e2e8f0',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontWeight: 700,
                                  fontSize: 14,
                                  color: '#64748b',
                                }}
                              >
                                {rel.facebookPage?.name?.slice(0, 1) || 'F'}
                              </div>
                            )}

                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <strong style={{ fontSize: '0.92rem', color: '#0f172a' }}>
                                  {rel.facebookPage?.name || 'Facebook Page'}
                                </strong>
                                {isCurrent && (
                                  <span
                                    style={{
                                      fontSize: '0.72rem',
                                      fontWeight: 700,
                                      background: '#4f46e5',
                                      color: '#ffffff',
                                      padding: '2px 7px',
                                      borderRadius: 4,
                                    }}
                                  >
                                    Página actual
                                  </span>
                                )}
                              </div>

                              <div
                                style={{ fontSize: '0.78rem', color: 'var(--muted)', marginTop: 2 }}
                              >
                                {isDone && rel.publishedAt
                                  ? `Publicada el ${new Date(rel.publishedAt).toLocaleString('es')}`
                                  : rel.scheduledFor
                                    ? `Programada para ${new Date(rel.scheduledFor).toLocaleString('es')}`
                                    : 'Sin fecha programada'}
                              </div>
                            </div>
                          </div>

                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              flexWrap: 'wrap',
                            }}
                          >
                            {isDone && rel.facebookPermalink && (
                              <FacebookExternalLink
                                url={rel.facebookPermalink}
                                className="btn secondary"
                                style={{
                                  fontSize: '0.78rem',
                                  padding: '4px 10px',
                                  textDecoration: 'none',
                                }}
                              />
                            )}

                            {!isCurrent && (
                              <Link
                                href={`/posts/${rel.id}`}
                                className="btn secondary"
                                style={{ fontSize: '0.78rem', padding: '4px 10px' }}
                              >
                                Ver detalle →
                              </Link>
                            )}

                            <span
                              className={`badge ${hasError && rel.failureResolution !== 'IGNORED' ? 'warn' : ''}`}
                              style={{
                                fontSize: '0.75rem',
                                padding: '3px 9px',
                                background: isDone
                                  ? '#ecfdf5'
                                  : rel.failureResolution === 'IGNORED'
                                    ? '#f3f4f6'
                                    : hasError
                                      ? '#fef2f2'
                                      : '#eff6ff',
                                color: isDone
                                  ? '#047857'
                                  : rel.failureResolution === 'IGNORED'
                                    ? '#4b5563'
                                    : hasError
                                      ? '#b91c1c'
                                      : '#1d4ed8',
                                border: `1px solid ${
                                  isDone
                                    ? '#a7f3d0'
                                    : rel.failureResolution === 'IGNORED'
                                      ? '#d1d5db'
                                      : hasError
                                        ? '#fecaca'
                                        : '#bfdbfe'
                                }`,
                              }}
                            >
                              {isDone
                                ? '✓ Publicada'
                                : rel.failureResolution === 'IGNORED'
                                  ? '⚠️ Fallido · ignorado'
                                  : hasError
                                    ? '⚠️ Con error'
                                    : isSched
                                      ? '🕒 Programada'
                                      : rel.status}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {(() => {
              const pagesList =
                post.relatedPosts && post.relatedPosts.length > 0 ? post.relatedPosts : [post];
              const publishedPages = pagesList.filter(
                (rel: any) =>
                  ['PUBLISHED', 'COMMENT_PENDING', 'COMPLETED', 'COMMENT_FAILED'].includes(
                    rel.status,
                  ) &&
                  (rel.facebookPostId || rel.facebookObjectId) &&
                  rel.facebookPage?.id,
              );

              if (publishedPages.length === 0) return null;

              const activeEntry =
                publishedPages.find((rel: any) => rel.id === activeCommentPostId) ??
                publishedPages.find((rel: any) => rel.id === post.id) ??
                publishedPages[0];
              const providerPostId =
                formatFacebookPagePostId(
                  activeEntry.facebookPage?.facebookPageId,
                  activeEntry.facebookPostId,
                ) ?? activeEntry.facebookObjectId;

              return (
                <div
                  style={{
                    marginTop: 28,
                    paddingTop: 22,
                    borderTop: '1px solid var(--border)',
                  }}
                >
                  {publishedPages.length > 1 && (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 8,
                        marginBottom: 16,
                      }}
                    >
                      {publishedPages.map((rel: any) => {
                        const isSelected = rel.id === activeEntry.id;
                        return (
                          <button
                            key={rel.id}
                            type="button"
                            className={isSelected ? 'btn' : 'btn secondary'}
                            onClick={() => setActiveCommentPostId(rel.id)}
                            style={{ padding: '6px 12px', fontSize: '0.84rem' }}
                          >
                            {rel.facebookPage?.name || 'Facebook Page'}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <CommentsPanel
                    key={`${activeEntry.facebookPage.id}:${providerPostId}`}
                    pageId={activeEntry.facebookPage.id}
                    postId={providerPostId}
                    pageName={activeEntry.facebookPage.name}
                  />
                </div>
              );
            })()}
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
              <div
                style={{
                  marginTop: 16,
                  padding: 14,
                  borderRadius: 8,
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  color: '#991b1b',
                  fontSize: '0.88rem',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    marginBottom: 4,
                    fontWeight: 700,
                  }}
                >
                  <span>🚫</span>
                  <span>Publicación programada cancelada</span>
                </div>
                <p style={{ margin: 0, fontSize: '0.82rem', color: '#b91c1c', lineHeight: 1.4 }}>
                  Tanto el archivo de video como la imagen miniatura fueron eliminados
                  permanentemente de Cloudflare R2 para no consumir almacenamiento.
                </p>
              </div>
            )}
          </aside>
        </div>
      )}
    </AppShell>
  );
}
