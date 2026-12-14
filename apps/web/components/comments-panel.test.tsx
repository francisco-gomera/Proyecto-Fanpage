import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommentsPanelView, submitCommentReply } from './comments-panel';

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: any) =>
    React.createElement('a', { href, ...props }, children),
}));

const noop = () => {};

describe('CommentsPanel UI states and reply submission', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders the empty state message when post has no comments', () => {
    vi.stubGlobal('React', React);
    const html = renderToStaticMarkup(
      React.createElement(CommentsPanelView, {
        pageName: 'Mi Fanpage',
        comments: [],
        nextCursor: null,
        loading: false,
        loadingMore: false,
        error: null,
        needsReconnect: false,
        replyDrafts: {},
        sendingReplyId: null,
        moderatingId: null,
        actionFeedback: null,
        onRefresh: noop,
        onLoadMore: noop,
        onDraftChange: noop,
        onReplySubmit: noop,
        onToggleHidden: noop,
        onDelete: noop,
      }),
    );

    expect(html).toContain('Esta publicación todavía no tiene comentarios');
  });

  it('renders error state with retry button and reconnect prompt on permission/auth errors', () => {
    vi.stubGlobal('React', React);
    const html = renderToStaticMarkup(
      React.createElement(CommentsPanelView, {
        pageName: 'Mi Fanpage',
        comments: [],
        nextCursor: null,
        loading: false,
        loadingMore: false,
        error: 'Esta Page ya no concede permiso para realizar esta acción.',
        needsReconnect: true,
        replyDrafts: {},
        sendingReplyId: null,
        moderatingId: null,
        actionFeedback: null,
        onRefresh: noop,
        onLoadMore: noop,
        onDraftChange: noop,
        onReplySubmit: noop,
        onToggleHidden: noop,
        onDelete: noop,
      }),
    );

    expect(html).toContain('Esta Page ya no concede permiso para realizar esta acción.');
    expect(html).toContain('Reintentar');
    expect(html).toContain('Reconectar Facebook');
    expect(html).toContain('href="/settings/facebook"');
  });

  it('renders comment list with author, counts, reply button and submits reply with mocked API', async () => {
    vi.stubGlobal('React', React);
    const html = renderToStaticMarkup(
      React.createElement(CommentsPanelView, {
        pageName: 'Mi Fanpage',
        comments: [
          {
            id: 'c_1',
            message: '¿Cuál es el precio?',
            createdTime: new Date().toISOString(),
            likeCount: 4,
            commentCount: 2,
            isHidden: false,
            author: { id: 'u1', name: 'Laura Gómez', pictureUrl: null },
          },
        ],
        nextCursor: 'cur_2',
        loading: false,
        loadingMore: false,
        error: null,
        needsReconnect: false,
        replyDrafts: { c_1: 'Te enviamos los detalles' },
        sendingReplyId: null,
        moderatingId: null,
        actionFeedback: null,
        onRefresh: noop,
        onLoadMore: noop,
        onDraftChange: noop,
        onReplySubmit: noop,
        onToggleHidden: noop,
        onDelete: noop,
      }),
    );

    expect(html).toContain('Laura Gómez');
    expect(html).toContain('¿Cuál es el precio?');
    expect(html).toContain('Responder como Mi Fanpage');
    expect(html).toContain('Cargar más');

    const apiClient = vi.fn().mockResolvedValue({ commentId: 'reply_1' });
    const reload = vi.fn().mockResolvedValue(undefined);

    const outcome = await submitCommentReply({
      pageId: 'page_1',
      commentId: 'c_1',
      rawMessage: '  Te enviamos los detalles  ',
      pageName: 'Mi Fanpage',
      apiClient: apiClient as never,
      reload,
    });

    expect(outcome).toEqual({
      ok: true,
      message: 'Respuesta publicada como Mi Fanpage.',
    });
    expect(apiClient).toHaveBeenCalledWith('/comments/c_1/replies', {
      method: 'POST',
      body: JSON.stringify({ pageId: 'page_1', message: 'Te enviamos los detalles' }),
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
