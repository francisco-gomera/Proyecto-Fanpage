import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  commentPostsQuerySchema,
  commentsQuerySchema,
  deleteCommentQuerySchema,
  formatFacebookPagePostId,
  parseCompositeFacebookId,
  replyToCommentSchema,
  setCommentHiddenSchema,
  type CommentPostsPageDto,
  type MetaApiError,
  type PostCommentsPageDto,
} from '@fanpage/contracts';
import { logger } from '@fanpage/logger';
import { PrismaService } from '../common/prisma.service';
import { TokenVaultService } from '../crypto/token-vault.service';
import { MetaGraphClient } from '../meta/meta-graph.client';

const log = logger.child({ context: 'CommentsService' });

@Injectable()
export class CommentsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(MetaGraphClient) private readonly meta: MetaGraphClient,
    @Inject(TokenVaultService) private readonly vault: TokenVaultService,
  ) {}

  private parseOrThrow<T>(
    result:
      | { success: true; data: T }
      | { success: false; error: { issues: Array<{ message: string }> } },
  ): T {
    if (!result.success) {
      throw new BadRequestException({
        code: 'INVALID_COMMENT_INPUT',
        message: result.error.issues[0]?.message ?? 'Parámetros de comentarios inválidos.',
      });
    }
    return result.data;
  }

  private async resolveOwnedPageToken(workspaceId: string, pageId: string) {
    const page = await this.prisma.facebookPage.findFirst({
      where: { id: pageId, workspaceId },
      select: {
        id: true,
        facebookPageId: true,
        name: true,
        accessStatus: true,
        pageTokenCiphertext: true,
        pageTokenIv: true,
        pageTokenAuthTag: true,
        encryptionKeyVersion: true,
      },
    });

    if (!page) {
      throw new NotFoundException({
        code: 'PAGE_NOT_OWNED',
        message: 'La Page no pertenece a este espacio.',
      });
    }

    if (page.accessStatus !== 'ACTIVE') {
      throw new ForbiddenException({
        code: 'META_AUTH_REQUIRED',
        message: 'Reconecta Facebook para renovar el acceso a esta Page.',
      });
    }

    const pageToken = this.vault.decrypt({
      ciphertext: page.pageTokenCiphertext,
      iv: page.pageTokenIv,
      authTag: page.pageTokenAuthTag,
      keyVersion: page.encryptionKeyVersion,
    });

    return { page, pageToken };
  }

  private mapGraphError(
    error: unknown,
    endpoint: string,
    ids: { pageId: string; postId?: string; commentId?: string },
  ): never {
    if (error instanceof HttpException) {
      throw error;
    }

    const metaError =
      error && typeof error === 'object' && 'category' in error ? (error as MetaApiError) : null;

    const category = metaError?.category ?? 'UNKNOWN';
    const userMessage = metaError?.userMessage ?? 'No se pudo completar la operación con Facebook.';

    log.warn('comments_graph_error', {
      endpoint,
      pageId: ids.pageId,
      postId: ids.postId,
      commentId: ids.commentId,
      category,
      code: metaError?.code,
      error_subcode: metaError?.subcode,
      metaMessage: metaError?.providerMessage,
      providerRequestId: metaError?.providerRequestId,
      result: 'error',
    });

    const diagnostics = {
      ...(metaError?.code ? { metaCode: metaError.code } : {}),
      ...(metaError?.subcode ? { metaSubcode: metaError.subcode } : {}),
      ...(metaError?.providerRequestId ? { providerRequestId: metaError.providerRequestId } : {}),
    };

    switch (category) {
      case 'AUTH':
        throw new UnauthorizedException({
          code: 'META_AUTH_REQUIRED',
          message: userMessage,
          category,
          ...diagnostics,
        });
      case 'PERMISSION':
        throw new ForbiddenException({
          code: 'META_PERMISSION_REQUIRED',
          message: userMessage,
          category,
          ...diagnostics,
        });
      case 'RATE_LIMIT':
        throw new HttpException(
          {
            code: 'META_RATE_LIMITED',
            message: userMessage,
            category,
            ...diagnostics,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      case 'VALIDATION':
        throw new BadRequestException({
          code: 'META_VALIDATION_ERROR',
          message: userMessage,
          category,
          ...diagnostics,
        });
      default:
        throw new BadGatewayException({
          code: 'META_UPSTREAM_ERROR',
          message: userMessage,
          category,
          ...diagnostics,
        });
    }
  }

  async listPosts(workspaceId: string, rawQuery: unknown): Promise<CommentPostsPageDto> {
    const query = this.parseOrThrow(commentPostsQuerySchema.safeParse(rawQuery ?? {}));
    const { page, pageToken } = await this.resolveOwnedPageToken(workspaceId, query.pageId);

    try {
      const result = await this.meta.listPagePublishedPosts({
        pageId: page.facebookPageId,
        pageToken,
        after: query.after,
        limit: query.limit,
      });

      log.info('comments_posts_listed', {
        endpoint: 'GET /v1/comments/posts',
        pageId: page.id,
        count: result.data.length,
        result: 'ok',
      });

      return result;
    } catch (error) {
      this.mapGraphError(error, 'GET /v1/comments/posts', { pageId: page.id });
    }
  }

  private assertCompositePostMatchesPage(
    postId: string,
    page: { id: string; facebookPageId: string },
  ) {
    const parsed = parseCompositeFacebookId(postId);
    if (parsed && parsed.prefix !== page.facebookPageId) {
      log.warn('comments_post_page_mismatch', {
        endpoint: 'GET /v1/comments',
        pageId: page.id,
        facebookPageId: page.facebookPageId,
        postId,
        result: 'error',
      });
      throw new BadRequestException({
        code: 'POST_PAGE_MISMATCH',
        message: 'La publicación seleccionada no pertenece a esta Facebook Page.',
      });
    }
  }

  private async resolveTargetPostId(
    workspaceId: string,
    page: { id: string; facebookPageId: string },
    pageToken: string,
    rawPostId: string,
  ): Promise<string> {
    const cleanPostId = rawPostId.trim();
    const parsed = parseCompositeFacebookId(cleanPostId);
    if (parsed) {
      this.assertCompositePostMatchesPage(cleanPostId, page);
      return cleanPostId;
    }

    if (!/^\d+$/.test(cleanPostId)) {
      return cleanPostId;
    }

    const scheduled = await this.prisma.scheduledPost?.findFirst?.({
      where: {
        workspaceId,
        facebookPageId: page.id,
        OR: [{ facebookPostId: cleanPostId }, { facebookObjectId: cleanPostId }],
      },
      select: { id: true, facebookObjectId: true, facebookPostId: true },
    });

    if (scheduled?.facebookPostId) {
      const normalized =
        formatFacebookPagePostId(page.facebookPageId, scheduled.facebookPostId) ?? cleanPostId;
      this.assertCompositePostMatchesPage(normalized, page);
      return normalized;
    }

    if (typeof this.meta.resolveVideoOrObjectPostId === 'function') {
      const resolved = await this.meta.resolveVideoOrObjectPostId({
        objectId: cleanPostId,
        pageId: page.facebookPageId,
        pageToken,
      });
      if (resolved) {
        this.assertCompositePostMatchesPage(resolved, page);
        return resolved;
      }
    }

    return cleanPostId;
  }

  async listComments(workspaceId: string, rawQuery: unknown): Promise<PostCommentsPageDto> {
    const query = this.parseOrThrow(commentsQuerySchema.safeParse(rawQuery ?? {}));
    const { page, pageToken } = await this.resolveOwnedPageToken(workspaceId, query.pageId);

    this.assertCompositePostMatchesPage(query.postId, page);

    let targetPostId = query.postId.trim();
    try {
      targetPostId = await this.resolveTargetPostId(workspaceId, page, pageToken, targetPostId);

      const result = await this.meta.listPostComments({
        postId: targetPostId,
        pageToken,
        after: query.after,
        limit: query.limit,
      });

      log.info('comments_listed', {
        endpoint: 'GET /v1/comments',
        pageId: page.id,
        postId: targetPostId,
        count: result.data.length,
        result: 'ok',
      });

      return result;
    } catch (error) {
      this.mapGraphError(error, 'GET /v1/comments', {
        pageId: page.id,
        postId: targetPostId,
      });
    }
  }

  async reply(
    workspaceId: string,
    commentId: string,
    rawBody: unknown,
  ): Promise<{ commentId: string }> {
    const cleanCommentId = commentId?.trim();
    if (!cleanCommentId) {
      throw new BadRequestException({
        code: 'INVALID_COMMENT_INPUT',
        message: 'El identificador del comentario es obligatorio.',
      });
    }

    const body = this.parseOrThrow(replyToCommentSchema.safeParse(rawBody ?? {}));
    const { page, pageToken } = await this.resolveOwnedPageToken(workspaceId, body.pageId);

    try {
      const result = await this.meta.replyToComment({
        commentId: cleanCommentId,
        pageToken,
        message: body.message,
      });

      log.info('comment_replied', {
        endpoint: 'POST /v1/comments/:commentId/replies',
        pageId: page.id,
        commentId: cleanCommentId,
        replyCommentId: result.commentId,
        result: 'ok',
      });

      return result;
    } catch (error) {
      this.mapGraphError(error, 'POST /v1/comments/:commentId/replies', {
        pageId: page.id,
        commentId: cleanCommentId,
      });
    }
  }

  async setHidden(
    workspaceId: string,
    commentId: string,
    rawBody: unknown,
  ): Promise<{ ok: boolean; isHidden: boolean }> {
    const cleanCommentId = commentId?.trim();
    if (!cleanCommentId) {
      throw new BadRequestException({
        code: 'INVALID_COMMENT_INPUT',
        message: 'El identificador del comentario es obligatorio.',
      });
    }

    const body = this.parseOrThrow(setCommentHiddenSchema.safeParse(rawBody ?? {}));
    const { page, pageToken } = await this.resolveOwnedPageToken(workspaceId, body.pageId);

    try {
      await this.meta.setCommentHidden({
        commentId: cleanCommentId,
        pageToken,
        isHidden: body.isHidden,
      });

      log.info('comment_visibility_updated', {
        endpoint: 'POST /v1/comments/:commentId/hidden',
        pageId: page.id,
        commentId: cleanCommentId,
        isHidden: body.isHidden,
        result: 'ok',
      });

      return { ok: true, isHidden: body.isHidden };
    } catch (error) {
      this.mapGraphError(error, 'POST /v1/comments/:commentId/hidden', {
        pageId: page.id,
        commentId: cleanCommentId,
      });
    }
  }

  async deleteComment(
    workspaceId: string,
    commentId: string,
    rawQuery: unknown,
  ): Promise<{ ok: boolean }> {
    const cleanCommentId = commentId?.trim();
    if (!cleanCommentId) {
      throw new BadRequestException({
        code: 'INVALID_COMMENT_INPUT',
        message: 'El identificador del comentario es obligatorio.',
      });
    }

    const query = this.parseOrThrow(deleteCommentQuerySchema.safeParse(rawQuery ?? {}));
    const { page, pageToken } = await this.resolveOwnedPageToken(workspaceId, query.pageId);

    try {
      await this.meta.deleteComment({
        commentId: cleanCommentId,
        pageToken,
      });

      log.info('comment_deleted', {
        endpoint: 'DELETE /v1/comments/:commentId',
        pageId: page.id,
        commentId: cleanCommentId,
        result: 'ok',
      });

      return { ok: true };
    } catch (error) {
      this.mapGraphError(error, 'DELETE /v1/comments/:commentId', {
        pageId: page.id,
        commentId: cleanCommentId,
      });
    }
  }
}
