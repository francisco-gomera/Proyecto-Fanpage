import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { StructuredLogger } from '@fanpage/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommentsService } from './comments.service';

function createSetup(overrides?: {
  page?: Record<string, any> | null;
  scheduledPost?: Record<string, any> | null;
}) {
  const page =
    overrides?.page === undefined
      ? {
          id: 'page_1',
          facebookPageId: '1528313347029165',
          name: 'Mi Fanpage',
          accessStatus: 'ACTIVE',
          pageTokenCiphertext: 'cipher',
          pageTokenIv: 'iv',
          pageTokenAuthTag: 'tag',
          encryptionKeyVersion: 1,
        }
      : overrides.page;

  const prisma = {
    facebookPage: {
      findFirst: vi.fn().mockResolvedValue(page),
    },
    scheduledPost: {
      findFirst: vi.fn().mockResolvedValue(overrides?.scheduledPost ?? null),
    },
  };

  const meta = {
    listPagePublishedPosts: vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    listPostComments: vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    resolveVideoOrObjectPostId: vi.fn().mockResolvedValue(null),
    replyToComment: vi.fn().mockResolvedValue({ commentId: 'reply_99' }),
    setCommentHidden: vi.fn().mockResolvedValue({ success: true }),
    deleteComment: vi.fn().mockResolvedValue({ success: true }),
  };

  const vault = {
    decrypt: vi.fn().mockReturnValue('secret-page-token-123'),
  };

  const service = new CommentsService(prisma as never, meta as never, vault as never);
  return { service, prisma, meta, vault };
}

describe('CommentsService (API unit tests)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns an empty list of comments when post has no comments', async () => {
    const { service, meta } = createSetup();
    const result = await service.listComments('ws_1', { pageId: 'page_1', postId: 'fb_post_1' });

    expect(result).toEqual({ data: [], nextCursor: null });
    expect(meta.listPostComments).toHaveBeenCalledWith({
      postId: 'fb_post_1',
      pageToken: 'secret-page-token-123',
      after: undefined,
      limit: 25,
    });
  });

  it('forwards cursor pagination and returns nextCursor', async () => {
    const { service, meta } = createSetup();
    meta.listPostComments.mockResolvedValueOnce({
      data: [
        {
          id: 'c1',
          message: 'Hola',
          createdTime: '2026-12-14T10:00:00Z',
          likeCount: 1,
          commentCount: 0,
          isHidden: false,
          author: { id: 'u1', name: 'Carlos', pictureUrl: null },
        },
      ],
      nextCursor: 'cursor_2',
    });

    const result = await service.listComments('ws_1', {
      pageId: 'page_1',
      postId: 'fb_post_1',
      after: 'cursor_1',
    });

    expect(result.nextCursor).toBe('cursor_2');
    expect(meta.listPostComments).toHaveBeenCalledWith(
      expect.objectContaining({ after: 'cursor_1' }),
    );
  });

  it('maps Meta permission error (403 / code 10) to ForbiddenException without raw Meta errors', async () => {
    const { service, meta } = createSetup();
    meta.listPostComments.mockRejectedValueOnce({
      category: 'PERMISSION',
      code: '10',
      isTransient: false,
      userMessage: 'Esta Page ya no concede permiso para realizar esta acción.',
      providerRequestId: 'fbtrace_123',
    });

    await expect(
      service.listComments('ws_1', { pageId: 'page_1', postId: 'fb_post_1' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('maps Meta auth error (401 / code 190) to UnauthorizedException', async () => {
    const { service, meta } = createSetup();
    meta.replyToComment.mockRejectedValueOnce({
      category: 'AUTH',
      code: '190',
      isTransient: false,
      userMessage: 'Reconecta Facebook para renovar el acceso.',
    });

    await expect(
      service.reply('ws_1', 'c1', { pageId: 'page_1', message: 'Hola' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('sends a reply successfully and never leaks token or comment text in response or logs', async () => {
    const { service, meta } = createSetup();
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const res = await service.reply('ws_1', 'c1', {
      pageId: 'page_1',
      message: '  Gracias por escribirnos!  ',
    });

    expect(res).toEqual({ commentId: 'reply_99' });
    expect(meta.replyToComment).toHaveBeenCalledWith({
      commentId: 'c1',
      pageToken: 'secret-page-token-123',
      message: 'Gracias por escribirnos!',
    });

    const serializedRes = JSON.stringify(res);
    const logs = stdoutSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(serializedRes).not.toContain('secret-page-token-123');
    expect(logs).not.toContain('secret-page-token-123');
    expect(logs).not.toContain('Gracias por escribirnos!');
  });

  it('rejects empty or oversized reply messages', async () => {
    const { service, meta } = createSetup();

    await expect(
      service.reply('ws_1', 'c1', { pageId: 'page_1', message: '   ' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.reply('ws_1', 'c1', { pageId: 'page_1', message: 'a'.repeat(2001) }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(meta.replyToComment).not.toHaveBeenCalled();
  });

  it('rejects composite postId belonging to a different Page without calling Graph', async () => {
    const { service, meta } = createSetup();

    await expect(
      service.listComments('ws_1', {
        pageId: 'page_1',
        postId: '1420558237818608_122113320399561795',
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        code: 'POST_PAGE_MISMATCH',
        message: 'La publicación seleccionada no pertenece a esta Facebook Page.',
      },
    });

    expect(meta.resolveVideoOrObjectPostId).not.toHaveBeenCalled();
    expect(meta.listPostComments).not.toHaveBeenCalled();
  });

  it('resolves unprefixed video/post ID from ScheduledPost or Graph to {facebookPageId}_{postId}', async () => {
    const { service: dbService, meta: dbMeta } = createSetup({
      scheduledPost: {
        id: 'sp_1',
        facebookObjectId: '1447196027396260',
        facebookPostId: '122112824403563097',
      },
    });

    await dbService.listComments('ws_1', {
      pageId: 'page_1',
      postId: '122112824403563097',
    });

    expect(dbMeta.listPostComments).toHaveBeenCalledWith({
      postId: '1528313347029165_122112824403563097',
      pageToken: 'secret-page-token-123',
      after: undefined,
      limit: 25,
    });
    expect(dbMeta.resolveVideoOrObjectPostId).not.toHaveBeenCalled();

    // When ScheduledPost has only video facebookObjectId (facebookPostId = null), resolves via Graph
    const { service: graphService, meta: graphMeta } = createSetup({
      scheduledPost: {
        id: 'sp_2',
        facebookObjectId: '1447996107436601',
        facebookPostId: null,
      },
    });
    graphMeta.resolveVideoOrObjectPostId.mockResolvedValueOnce(
      '1528313347029165_122199999999999999',
    );

    await graphService.listComments('ws_1', {
      pageId: 'page_1',
      postId: '1447996107436601',
    });

    expect(graphMeta.resolveVideoOrObjectPostId).toHaveBeenCalledWith({
      objectId: '1447996107436601',
      pageId: '1528313347029165',
      pageToken: 'secret-page-token-123',
    });
    expect(graphMeta.listPostComments).toHaveBeenCalledWith({
      postId: '1528313347029165_122199999999999999',
      pageToken: 'secret-page-token-123',
      after: undefined,
      limit: 25,
    });
  });

  it('logs Meta code, error_subcode and metaMessage (without secrets) and returns metaCode/metaSubcode in API error response', async () => {
    const { service, meta } = createSetup();
    const warnSpy = vi.spyOn(StructuredLogger.prototype, 'warn');

    meta.replyToComment.mockRejectedValueOnce({
      category: 'RATE_LIMIT',
      code: '368',
      subcode: '1390008',
      isTransient: false,
      userMessage:
        'Meta limitó temporalmente esta acción para proteger contra spam. Vuelve a intentarlo más tarde.',
      providerMessage: 'Limitamos la frecuencia con la que puedes publicar o comentar.',
      providerRequestId: 'fbtrace_368',
    });

    let caught: any;
    try {
      await service.reply('ws_1', '122100715101571125_2047394693296501', {
        pageId: 'page_1',
        message: 'Gracias por comentar',
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeDefined();
    expect(caught.getStatus()).toBe(429);
    expect(caught.getResponse()).toEqual({
      code: 'META_RATE_LIMITED',
      message:
        'Meta limitó temporalmente esta acción para proteger contra spam. Vuelve a intentarlo más tarde.',
      category: 'RATE_LIMIT',
      metaCode: '368',
      metaSubcode: '1390008',
      providerRequestId: 'fbtrace_368',
    });

    expect(warnSpy).toHaveBeenCalledWith(
      'comments_graph_error',
      expect.objectContaining({
        endpoint: 'POST /v1/comments/:commentId/replies',
        pageId: 'page_1',
        commentId: '122100715101571125_2047394693296501',
        code: '368',
        error_subcode: '1390008',
        metaMessage: 'Limitamos la frecuencia con la que puedes publicar o comentar.',
      }),
    );

    const serializedWarn = JSON.stringify(warnSpy.mock.calls);
    expect(serializedWarn).not.toContain('secret-page-token-123');
    expect(serializedWarn).not.toContain('Gracias por comentar');
  });

  it('rejects requests for a Page that does not belong to the user workspace', async () => {
    const { service, meta } = createSetup({ page: null });

    await expect(service.listPosts('ws_other', { pageId: 'page_1' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      service.reply('ws_other', 'c1', { pageId: 'page_1', message: 'Hola' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(meta.listPagePublishedPosts).not.toHaveBeenCalled();
    expect(meta.replyToComment).not.toHaveBeenCalled();
  });
});
