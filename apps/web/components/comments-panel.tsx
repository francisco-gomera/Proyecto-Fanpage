'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { FacebookCommentDto, PostCommentsPageDto } from '@fanpage/contracts';
import {
  Eye,
  EyeOff,
  Heart,
  MessageCircle,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { api, isAuthOrPermissionApiError } from '../lib/api';

export type CommentsPanelProps = {
  pageId: string;
  postId: string;
  pageName?: string;
};

export type CommentsPanelViewProps = {
  pageName?: string;
  comments: FacebookCommentDto[];
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  needsReconnect: boolean;
  replyDrafts: Record<string, string>;
  sendingReplyId: string | null;
  moderatingId: string | null;
  actionFeedback: { type: 'success' | 'error'; message: string } | null;
  onRefresh: () => void;
  onLoadMore: (cursor: string) => void;
  onDraftChange: (commentId: string, value: string) => void;
  onReplySubmit: (commentId: string) => void;
  onToggleHidden: (comment: FacebookCommentDto) => void;
  onDelete: (commentId: string) => void;
};

export function formatRelativeDate(iso: string): string {
  const timestamp = new Date(iso).getTime();
  if (Number.isNaN(timestamp)) return 'Fecha desconocida';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return 'Hace un momento';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Hace ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `Hace ${diffHours} h`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `Hace ${diffDays} d`;
  return new Date(timestamp).toLocaleDateString('es', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export async function submitCommentReply(params: {
  pageId: string;
  commentId: string;
  rawMessage: string;
  pageName?: string;
  apiClient?: typeof api;
  reload: () => Promise<void>;
}): Promise<
  { ok: true; message: string } | { ok: false; message: string; needsReconnect: boolean }
> {
  const trimmed = params.rawMessage.trim();
  if (!trimmed) {
    return { ok: false, message: 'Escribe una respuesta antes de enviar.', needsReconnect: false };
  }
  if (trimmed.length > 2000) {
    return {
      ok: false,
      message: 'La respuesta no puede superar los 2000 caracteres.',
      needsReconnect: false,
    };
  }

  const client = params.apiClient ?? api;
  try {
    await client<{ commentId: string }>(
      `/comments/${encodeURIComponent(params.commentId)}/replies`,
      {
        method: 'POST',
        body: JSON.stringify({ pageId: params.pageId, message: trimmed }),
      },
    );
    await params.reload();
    return {
      ok: true,
      message: `Respuesta publicada como ${params.pageName || 'la Page'}.`,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'No se pudo enviar la respuesta.',
      needsReconnect: isAuthOrPermissionApiError(err),
    };
  }
}

export function CommentsPanelView({
  pageName,
  comments,
  nextCursor,
  loading,
  loadingMore,
  error,
  needsReconnect,
  replyDrafts,
  sendingReplyId,
  moderatingId,
  actionFeedback,
  onRefresh,
  onLoadMore,
  onDraftChange,
  onReplySubmit,
  onToggleHidden,
  onDelete,
}: CommentsPanelViewProps) {
  return (
    <div>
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <MessageCircle size={18} style={{ color: '#4f46e5' }} />
          <strong style={{ fontSize: '0.98rem', color: 'var(--ink)' }}>
            Comentarios {pageName ? `· ${pageName}` : ''}
          </strong>
        </div>
        <button
          type="button"
          className="btn secondary"
          disabled={loading || loadingMore}
          onClick={onRefresh}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px' }}
        >
          <RefreshCw size={14} />
          Actualizar
        </button>
      </div>

      {actionFeedback && (
        <div
          className={actionFeedback.type === 'success' ? 'success' : 'error'}
          style={{ marginBottom: 12 }}
        >
          {actionFeedback.message}
        </div>
      )}

      {needsReconnect && (
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 10,
            background: '#fef3c7',
            border: '1px solid #fde68a',
            color: '#92400e',
            marginBottom: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.88rem' }}>
            <ShieldAlert size={16} />
            <span>
              Esta Page requiere renovar permisos o sesión con Meta para leer o responder
              comentarios.
            </span>
          </div>
          <Link href="/settings/facebook" className="btn secondary" style={{ padding: '6px 12px' }}>
            Reconectar Facebook
          </Link>
        </div>
      )}

      {loading && (
        <div style={{ padding: '24px 0', color: 'var(--muted)', fontSize: '0.92rem' }}>
          Cargando comentarios…
        </div>
      )}

      {!loading && error && (
        <div
          className="error"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            className="btn secondary"
            onClick={onRefresh}
            style={{ padding: '6px 12px' }}
          >
            Reintentar
          </button>
        </div>
      )}

      {!loading && !error && comments.length === 0 && (
        <div
          style={{
            padding: '28px 16px',
            textAlign: 'center',
            borderRadius: 12,
            border: '1px dashed var(--border, #e2e8f0)',
            color: 'var(--muted)',
            fontSize: '0.92rem',
          }}
        >
          Esta publicación todavía no tiene comentarios
        </div>
      )}

      {!loading && comments.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {comments.map((comment) => {
            const draft = replyDrafts[comment.id] ?? '';
            const isSending = sendingReplyId === comment.id;
            const isModerating = moderatingId === comment.id;
            const replyLabel = `Responder como ${pageName || 'la Page'}`;

            return (
              <div
                key={comment.id}
                style={{
                  padding: 14,
                  borderRadius: 12,
                  border: '1px solid var(--border, #e2e8f0)',
                  background: comment.isHidden ? '#f8fafc' : '#ffffff',
                  opacity: comment.isHidden ? 0.85 : 1,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 12,
                    marginBottom: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {comment.author.pictureUrl ? (
                      <img
                        src={comment.author.pictureUrl}
                        alt={comment.author.name}
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: '50%',
                          objectFit: 'cover',
                        }}
                      />
                    ) : (
                      <span
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: '50%',
                          background: '#e0e7ff',
                          color: '#3730a3',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 700,
                          fontSize: 13,
                        }}
                      >
                        {comment.author.name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: '0.9rem', color: 'var(--ink)' }}>
                          {comment.author.name}
                        </strong>
                        {comment.isHidden && (
                          <span
                            className="badge"
                            style={{
                              fontSize: '0.72rem',
                              background: '#f1f5f9',
                              color: '#475569',
                            }}
                          >
                            Oculto
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                        {formatRelativeDate(comment.createdTime)}
                      </span>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className="btn secondary"
                      title={comment.isHidden ? 'Mostrar comentario' : 'Ocultar comentario'}
                      disabled={isModerating}
                      onClick={() => onToggleHidden(comment)}
                      style={{ padding: '4px 8px', fontSize: '0.75rem' }}
                    >
                      {comment.isHidden ? <Eye size={13} /> : <EyeOff size={13} />}
                    </button>
                    <button
                      type="button"
                      className="btn secondary"
                      title="Eliminar comentario"
                      disabled={isModerating}
                      onClick={() => onDelete(comment.id)}
                      style={{ padding: '4px 8px', fontSize: '0.75rem', color: '#dc2626' }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                <p
                  style={{
                    margin: '0 0 10px',
                    fontSize: '0.92rem',
                    color: 'var(--ink)',
                    whiteSpace: 'pre-wrap',
                    lineHeight: 1.45,
                  }}
                >
                  {comment.message || '[Comentario sin texto]'}
                </p>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 16,
                    fontSize: '0.8rem',
                    color: 'var(--muted)',
                    marginBottom: 12,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Heart size={13} /> {comment.likeCount}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <MessageCircle size={13} /> {comment.commentCount}{' '}
                    {comment.commentCount === 1 ? 'respuesta' : 'respuestas'}
                  </span>
                </div>

                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    onReplySubmit(comment.id);
                  }}
                  style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                >
                  <textarea
                    rows={2}
                    maxLength={2000}
                    value={draft}
                    disabled={isSending}
                    placeholder={`Escribe una respuesta para ${comment.author.name}…`}
                    onChange={(event) => onDraftChange(comment.id, event.target.value)}
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--border, #cbd5e1)',
                      fontSize: '0.88rem',
                      resize: 'vertical',
                    }}
                  />
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <span style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>
                      {draft.trim().length} / 2000
                    </span>
                    <button
                      type="submit"
                      className="btn"
                      disabled={isSending || !draft.trim()}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '6px 14px',
                        fontSize: '0.84rem',
                      }}
                    >
                      <Send size={13} />
                      {isSending ? 'Enviando…' : replyLabel}
                    </button>
                  </div>
                </form>
              </div>
            );
          })}

          {nextCursor && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 4 }}>
              <button
                type="button"
                className="btn secondary"
                disabled={loadingMore}
                onClick={() => onLoadMore(nextCursor)}
              >
                {loadingMore ? 'Cargando más…' : 'Cargar más'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function CommentsPanel({ pageId, postId, pageName }: CommentsPanelProps) {
  const [comments, setComments] = useState<FacebookCommentDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsReconnect, setNeedsReconnect] = useState(false);

  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [sendingReplyId, setSendingReplyId] = useState<string | null>(null);
  const [moderatingId, setModeratingId] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  const loadComments = useCallback(
    async (cursor?: string) => {
      if (!pageId || !postId) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const reqId = ++requestSeqRef.current;

      if (cursor) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
        setNeedsReconnect(false);
      }

      try {
        const params = new URLSearchParams({ pageId, postId });
        if (cursor) params.set('after', cursor);

        const res = await api<PostCommentsPageDto>(`/comments?${params.toString()}`, {
          signal: controller.signal,
        });
        if (reqId !== requestSeqRef.current || controller.signal.aborted) return;

        setComments((prev) => (cursor ? [...prev, ...res.data] : res.data));
        setNextCursor(res.nextCursor);
        setError(null);
        setNeedsReconnect(false);
      } catch (err) {
        if (
          controller.signal.aborted ||
          reqId !== requestSeqRef.current ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        setError(err instanceof Error ? err.message : 'No se pudieron cargar los comentarios.');
        setNeedsReconnect(isAuthOrPermissionApiError(err));
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [pageId, postId],
  );

  useEffect(() => {
    setComments([]);
    setNextCursor(null);
    setError(null);
    setNeedsReconnect(false);
    setActionFeedback(null);
    void loadComments();
    return () => {
      abortRef.current?.abort();
      requestSeqRef.current += 1;
    };
  }, [loadComments]);

  async function handleReply(commentId: string) {
    if (sendingReplyId) return;
    setSendingReplyId(commentId);
    setActionFeedback(null);

    const outcome = await submitCommentReply({
      pageId,
      commentId,
      rawMessage: replyDrafts[commentId] ?? '',
      pageName,
      reload: () => loadComments(),
    });

    if (outcome.ok) {
      setReplyDrafts((prev) => ({ ...prev, [commentId]: '' }));
      setActionFeedback({ type: 'success', message: outcome.message });
    } else {
      setActionFeedback({ type: 'error', message: outcome.message });
      if (outcome.needsReconnect) {
        setNeedsReconnect(true);
      }
    }
    setSendingReplyId(null);
  }

  async function handleToggleHidden(comment: FacebookCommentDto) {
    if (moderatingId) return;
    setModeratingId(comment.id);
    setActionFeedback(null);

    try {
      await api(`/comments/${encodeURIComponent(comment.id)}/hidden`, {
        method: 'POST',
        body: JSON.stringify({ pageId, isHidden: !comment.isHidden }),
      });
      setComments((prev) =>
        prev.map((c) => (c.id === comment.id ? { ...c, isHidden: !comment.isHidden } : c)),
      );
      setActionFeedback({
        type: 'success',
        message: !comment.isHidden ? 'Comentario ocultado.' : 'Comentario visible nuevamente.',
      });
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'No se pudo actualizar la visibilidad.',
      });
      if (isAuthOrPermissionApiError(err)) {
        setNeedsReconnect(true);
      }
    } finally {
      setModeratingId(null);
    }
  }

  async function handleDelete(commentId: string) {
    if (moderatingId) return;
    if (
      typeof window !== 'undefined' &&
      !window.confirm('¿Eliminar este comentario de Facebook?')
    ) {
      return;
    }
    setModeratingId(commentId);
    setActionFeedback(null);

    try {
      await api(`/comments/${encodeURIComponent(commentId)}?pageId=${encodeURIComponent(pageId)}`, {
        method: 'DELETE',
      });
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      setActionFeedback({ type: 'success', message: 'Comentario eliminado.' });
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'No se pudo eliminar el comentario.',
      });
      if (isAuthOrPermissionApiError(err)) {
        setNeedsReconnect(true);
      }
    } finally {
      setModeratingId(null);
    }
  }

  return (
    <CommentsPanelView
      pageName={pageName}
      comments={comments}
      nextCursor={nextCursor}
      loading={loading}
      loadingMore={loadingMore}
      error={error}
      needsReconnect={needsReconnect}
      replyDrafts={replyDrafts}
      sendingReplyId={sendingReplyId}
      moderatingId={moderatingId}
      actionFeedback={actionFeedback}
      onRefresh={() => void loadComments()}
      onLoadMore={(cursor) => void loadComments(cursor)}
      onDraftChange={(commentId, value) =>
        setReplyDrafts((prev) => ({ ...prev, [commentId]: value }))
      }
      onReplySubmit={(commentId) => void handleReply(commentId)}
      onToggleHidden={(comment) => void handleToggleHidden(comment)}
      onDelete={(commentId) => void handleDelete(commentId)}
    />
  );
}
