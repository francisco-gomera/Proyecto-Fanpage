import { logger } from '@fanpage/logger';
import { Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import zlib from 'node:zlib';
import {
  formatFacebookPagePostId,
  parseCompositeFacebookId,
  type CommentPagePostDto,
  type FacebookCommentDto,
  type MetaApiError,
} from '@fanpage/contracts';

type GraphError = {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    is_transient?: boolean;
    fbtrace_id?: string;
  };
};

function sanitizeMetaErrorMessage(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/(access_token|appsecret_proof)=[^&\s)"']+/gi, '$1=[REDACTED]')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > 500 ? `${cleaned.slice(0, 497)}...` : cleaned;
}

const INSIGHTS_VIEWS_METRIC = process.env.META_INSIGHTS_VIEWS_METRIC || 'page_media_view';

export type PageAnalyticsProfile = {
  id: string;
  followersCount: number | null;
};

export type PublishedPostMetric = {
  providerPostId: string;
  createdAt: Date;
  likeCount: number;
  commentCount: number;
};

export type DailyPageView = {
  date: Date;
  views: bigint;
};

function decodeBody(buffer: Buffer, encodingHeader: string | null): Buffer {
  const encoding = encodingHeader?.toLowerCase().trim();

  switch (encoding) {
    case undefined:
    case null:
    case '':
    case 'identity':
      if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
        return zlib.gunzipSync(buffer);
      }
      return buffer;

    case 'gzip':
    case 'x-gzip':
      return zlib.gunzipSync(buffer);

    case 'deflate':
      try {
        return zlib.inflateSync(buffer);
      } catch {
        return zlib.inflateRawSync(buffer);
      }

    case 'br':
      return zlib.brotliDecompressSync(buffer);

    case 'zstd':
      if ('zstdDecompressSync' in zlib && typeof (zlib as any).zstdDecompressSync === 'function') {
        return (zlib as any).zstdDecompressSync(buffer);
      }
      throw new Error('Zstd response received but current Node runtime cannot decode it');

    default:
      if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
        return zlib.gunzipSync(buffer);
      }
      throw new Error(`Unsupported Content-Encoding from Meta: ${encoding}`);
  }
}

async function parseJsonResponse<T>(response: Response): Promise<T> {
  const arrayBuffer = await response.arrayBuffer();
  const rawBuffer = Buffer.from(arrayBuffer);

  try {
    return JSON.parse(rawBuffer.toString('utf8')) as T;
  } catch {
    // fallback defensivo si el body requiere descompresión manual
  }

  const encoding = response.headers.get('content-encoding');
  let decodedBuffer: Buffer;

  try {
    decodedBuffer = decodeBody(rawBuffer, encoding);
  } catch (decodeError) {
    logger.error('Meta response body decompression failed', decodeError, {
      context: 'MetaGraphClient',
      status: response.status,
      contentType: response.headers.get('content-type'),
      contentEncoding: encoding,
      contentLength: response.headers.get('content-length'),
      firstBytesHex: rawBuffer.subarray(0, 12).toString('hex'),
      bodyLength: rawBuffer.length,
    });
    throw decodeError;
  }

  try {
    return JSON.parse(decodedBuffer.toString('utf8')) as T;
  } catch (originalError) {
    logger.error('Meta returned a non-JSON response body', originalError, {
      context: 'MetaGraphClient',
      status: response.status,
      contentType: response.headers.get('content-type'),
      contentEncoding: encoding,
      contentLength: response.headers.get('content-length'),
      firstBytesHex: decodedBuffer.subarray(0, 12).toString('hex'),
      rawBytesHex: rawBuffer.subarray(0, 12).toString('hex'),
      bodyLength: decodedBuffer.length,
    });
    throw originalError;
  }
}

@Injectable()
export class MetaGraphClient {
  private get baseUrl() {
    return `https://graph.facebook.com/${process.env.META_GRAPH_API_VERSION}`;
  }
  private proof(token: string) {
    return createHmac('sha256', process.env.META_APP_SECRET!).update(token).digest('hex');
  }
  private async request<T>(
    path: string,
    init: RequestInit & { token?: string; retries?: number } = {},
  ): Promise<T> {
    const maxRetries = init.retries ?? 0;
    let attempt = 0;

    while (true) {
      try {
        const url = new URL(`${this.baseUrl}/${path.replace(/^\//, '')}`);
        const token = init.token;
        const requestInit: RequestInit = { ...init };
        delete (requestInit as { token?: string }).token;
        delete (requestInit as { retries?: number }).retries;
        if (token) {
          url.searchParams.set('access_token', token);
          url.searchParams.set('appsecret_proof', this.proof(token));
        }
        const timeoutMs = Number(process.env.META_READ_TIMEOUT_MS || 20000);
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const signal = requestInit.signal
          ? AbortSignal.any([requestInit.signal, timeoutSignal])
          : timeoutSignal;

        const response = await fetch(url, {
          ...requestInit,
          signal,
          headers: {
            accept: 'application/json',
            'accept-encoding': 'identity',
            ...requestInit.headers,
          },
        });
        const body = await parseJsonResponse<T & GraphError>(response);
        if (!response.ok || body.error)
          throw this.normalize(
            body.error,
            response.status,
            response.headers.get('x-fb-trace-id') ?? undefined,
          );
        return body;
      } catch (error: any) {
        if (
          attempt < maxRetries &&
          error &&
          typeof error === 'object' &&
          (error.isTransient === true || error.category === 'TRANSIENT')
        ) {
          attempt++;
          await new Promise((r) => setTimeout(r, Math.min(500 * Math.pow(2, attempt), 3000)));
          continue;
        }
        throw error;
      }
    }
  }
  private normalize(error: GraphError['error'], status: number, requestId?: string): MetaApiError {
    const auth = status === 401 || error?.code === 190;
    const permission =
      status === 403 || error?.code === 10 || error?.code === 200 || error?.code === 298;
    const actionLimited = error?.code === 368;
    const transientRate =
      status === 429 ||
      error?.code === 4 ||
      error?.code === 17 ||
      error?.code === 32 ||
      error?.code === 613;
    const rate = transientRate || actionLimited;
    return {
      category: auth
        ? 'AUTH'
        : permission
          ? 'PERMISSION'
          : rate
            ? 'RATE_LIMIT'
            : status >= 500 || error?.is_transient
              ? 'TRANSIENT'
              : status < 500
                ? 'VALIDATION'
                : 'UNKNOWN',
      code: String(error?.code ?? status),
      subcode: error?.error_subcode !== undefined ? String(error.error_subcode) : undefined,
      isTransient: actionLimited
        ? false
        : Boolean(error?.is_transient || transientRate || status >= 500),
      userMessage: auth
        ? 'Reconecta Facebook para renovar el acceso.'
        : permission
          ? 'Esta Page ya no concede permiso para realizar esta acción.'
          : actionLimited
            ? 'Meta limitó temporalmente esta acción para proteger contra spam. Vuelve a intentarlo más tarde.'
            : transientRate
              ? 'Meta limitó temporalmente las solicitudes; volveremos a intentarlo.'
              : 'Meta rechazó la solicitud. Revisa el contenido y vuelve a intentarlo.',
      providerMessage: sanitizeMetaErrorMessage(error?.message),
      providerRequestId: error?.fbtrace_id ?? requestId,
    };
  }
  async exchangeCode(code: string) {
    const url = new URL(`${this.baseUrl}/oauth/access_token`);
    url.searchParams.set('client_id', process.env.META_APP_ID!);
    url.searchParams.set('client_secret', process.env.META_APP_SECRET!);
    url.searchParams.set('redirect_uri', process.env.META_REDIRECT_URI!);
    url.searchParams.set('code', code);
    let response: Response;
    let body: { access_token?: string; expires_in?: number; error?: any };
    try {
      response = await fetch(url, {
        headers: {
          accept: 'application/json',
          'accept-encoding': 'identity',
        },
      });
      body = await parseJsonResponse<any>(response);
    } catch (netErr: any) {
      const errLog = `[exchangeCode Network Error] ${new Date().toISOString()}: ${netErr?.message} ${netErr?.stack}\n`;
      logger.error(errLog, undefined, { context: 'MetaGraphClient' });
      throw netErr;
    }

    if (!response.ok || !body.access_token) {
      const errLog = `[exchangeCode Response Error] ${new Date().toISOString()}: status=${response.status}, body=${JSON.stringify(body)}\n`;
      logger.error(errLog, undefined, { context: 'MetaGraphClient' });
      throw new Error(
        `Meta token exchange failed (${response.status}): ${body?.error?.message || JSON.stringify(body)}`,
      );
    }
    return { token: body.access_token, expiresIn: body.expires_in };
  }
  inspectToken(token: string) {
    return this.request<{
      data: {
        app_id: string;
        user_id: string;
        is_valid: boolean;
        expires_at: number;
        scopes: string[];
      };
    }>(`debug_token?input_token=${encodeURIComponent(token)}`, {
      token: `${process.env.META_APP_ID}|${process.env.META_APP_SECRET}`,
    });
  }
  getProfile(token: string) {
    return this.request<{
      id: string;
      name?: string;
      email?: string;
      picture?: { data?: { url?: string } };
    }>('me?fields=id,name,email,picture', { token });
  }
  async listManagedPages(token: string) {
    type Page = {
      id: string;
      name: string;
      access_token: string;
      tasks?: string[];
      picture?: { data?: { url?: string } };
    };
    type PageResponse = {
      data: Array<{
        id: Page['id'];
        name: Page['name'];
        access_token: Page['access_token'];
        tasks?: Page['tasks'];
        picture?: Page['picture'];
      }>;
      paging?: { cursors?: { after?: string }; next?: string };
    };
    const pages: Page[] = [];
    const seenCursors = new Set<string>();
    let path = 'me/accounts?fields=id,name,access_token,tasks,picture&limit=100';
    while (path) {
      const response: PageResponse = await this.request<PageResponse>(path, { token });
      pages.push(...response.data);
      const after: string | undefined = response.paging?.cursors?.after;
      if (!response.paging?.next || !after || seenCursors.has(after)) break;
      seenCursors.add(after);
      path = `me/accounts?fields=id,name,access_token,tasks,picture&limit=100&after=${encodeURIComponent(after)}`;
    }
    return pages;
  }

  async getPageAnalyticsProfile(pageId: string, pageToken: string): Promise<PageAnalyticsProfile> {
    const data = await this.request<{
      id: string;
      followers_count?: number;
    }>(`${pageId}?fields=id,followers_count`, { token: pageToken, retries: 2 });

    return {
      id: data.id,
      followersCount: typeof data.followers_count === 'number' ? data.followers_count : null,
    };
  }

  async listPublishedPostMetrics(params: {
    pageId: string;
    pageToken: string;
    since?: Date;
    until?: Date;
  }): Promise<PublishedPostMetric[]> {
    type PostItem = {
      id: string;
      created_time: string;
      reactions?: {
        summary?: {
          total_count?: number;
        };
      };
      comments?: {
        summary?: {
          total_count?: number;
        };
      };
    };

    type PostResponse = {
      data: PostItem[];
      paging?: {
        cursors?: {
          after?: string;
        };
        next?: string;
      };
    };

    const metrics: PublishedPostMetric[] = [];
    const seenCursors = new Set<string>();

    const queryParams = new URLSearchParams({
      fields:
        'id,created_time,reactions.type(LIKE).limit(0).summary(total_count),comments.limit(0).summary(true)',
      limit: '100',
    });
    if (params.since) {
      queryParams.set('since', String(Math.floor(params.since.getTime() / 1000)));
    }
    if (params.until) {
      queryParams.set('until', String(Math.floor(params.until.getTime() / 1000)));
    }

    let path = `${params.pageId}/published_posts?${queryParams.toString()}`;

    while (path) {
      const response: PostResponse = await this.request<PostResponse>(path, {
        token: params.pageToken,
        retries: 2,
      });

      for (const item of response.data ?? []) {
        metrics.push({
          providerPostId: item.id,
          createdAt: new Date(item.created_time),
          likeCount: item.reactions?.summary?.total_count ?? 0,
          commentCount: item.comments?.summary?.total_count ?? 0,
        });
      }

      const after: string | undefined = response.paging?.cursors?.after;
      if (!response.paging?.next || !after || seenCursors.has(after)) break;
      seenCursors.add(after);

      queryParams.set('after', after);
      path = `${params.pageId}/published_posts?${queryParams.toString()}`;
    }

    return metrics;
  }

  async getDailyPageViews(params: {
    pageId: string;
    pageToken: string;
    since?: Date;
    until?: Date;
  }): Promise<DailyPageView[]> {
    type InsightsValue = {
      value: number | Record<string, number>;
      end_time: string;
    };
    type InsightsItem = {
      name: string;
      period: string;
      values: InsightsValue[];
    };
    type InsightsResponse = {
      data: InsightsItem[];
    };

    const queryParams = new URLSearchParams({
      metric: INSIGHTS_VIEWS_METRIC,
      period: 'day',
    });
    if (params.since) {
      queryParams.set('since', String(Math.floor(params.since.getTime() / 1000)));
    }
    if (params.until) {
      queryParams.set('until', String(Math.floor(params.until.getTime() / 1000)));
    }

    const path = `${params.pageId}/insights?${queryParams.toString()}`;
    const result: DailyPageView[] = [];

    try {
      const response = await this.request<InsightsResponse>(path, {
        token: params.pageToken,
        retries: 2,
      });
      const metricItem =
        response.data?.find((item) => item.name === INSIGHTS_VIEWS_METRIC) ?? response.data?.[0];

      if (metricItem?.values) {
        for (const item of metricItem.values) {
          const rawDate = new Date(item.end_time);
          const date = new Date(
            Date.UTC(rawDate.getUTCFullYear(), rawDate.getUTCMonth(), rawDate.getUTCDate()),
          );

          let val = 0;
          if (typeof item.value === 'number') {
            val = item.value;
          } else if (item.value && typeof item.value === 'object') {
            val = Object.values(item.value).reduce((sum, v) => sum + (Number(v) || 0), 0);
          }

          result.push({
            date,
            views: BigInt(Math.max(0, Math.floor(val))),
          });
        }
      }
    } catch (error: any) {
      if (error && typeof error === 'object' && error.category === 'PERMISSION') {
        const enrichedError: MetaApiError = {
          ...error,
          code: 'ANALYTICS_PERMISSION_REQUIRED',
          userMessage: 'Reautoriza Facebook para habilitar Analíticas.',
        };
        throw enrichedError;
      }
      throw error;
    }

    return result;
  }

  async resolveVideoOrObjectPostId(params: {
    objectId: string;
    pageId: string;
    pageToken: string;
  }): Promise<string | null> {
    const cleanObjectId = params.objectId.trim();
    if (!cleanObjectId) return null;

    try {
      const node = await this.request<{ id?: string; post_id?: string }>(
        `${cleanObjectId}?fields=id,post_id`,
        {
          token: params.pageToken,
          retries: 1,
        },
      );

      if (typeof node.post_id === 'string' && node.post_id.trim()) {
        const parsed = parseCompositeFacebookId(node.post_id);
        if (parsed) {
          return `${parsed.prefix}_${parsed.objectId}`;
        }
        return formatFacebookPagePostId(params.pageId, node.post_id);
      }
    } catch (error: any) {
      if (error && typeof error === 'object' && error.code === '12') {
        // Unprefixed Page story/post ID triggers (#12) singular statuses deprecation
        return formatFacebookPagePostId(params.pageId, cleanObjectId);
      }
      throw error;
    }

    // Fallback: look up matching post in /{pageId}/published_posts via attachment target id
    type PublishedPostNode = {
      id: string;
      attachments?: {
        data?: Array<{
          target?: { id?: string };
        }>;
      };
    };
    const posts = await this.request<{ data?: PublishedPostNode[] }>(
      `${params.pageId}/published_posts?fields=id,attachments{target{id}}&limit=50`,
      {
        token: params.pageToken,
        retries: 1,
      },
    );

    const expectedComposite = `${params.pageId}_${cleanObjectId}`;
    const match = (posts.data ?? []).find(
      (item) =>
        item.id === expectedComposite ||
        item.attachments?.data?.some((att) => att.target?.id === cleanObjectId),
    );
    return match?.id ?? null;
  }

  async listPagePublishedPosts(params: {
    pageId: string;
    pageToken: string;
    after?: string | undefined;
    limit?: number | undefined;
  }): Promise<{ data: CommentPagePostDto[]; nextCursor: string | null }> {
    type PostNode = {
      id: string;
      message?: string;
      created_time: string;
      full_picture?: string;
      permalink_url?: string;
      comments?: {
        summary?: {
          total_count?: number;
        };
      };
    };
    type PostsResponse = {
      data?: PostNode[];
      paging?: {
        cursors?: { after?: string };
        next?: string;
      };
    };

    const queryParams = new URLSearchParams({
      fields: 'id,message,created_time,full_picture,permalink_url,comments.limit(0).summary(true)',
      limit: String(params.limit ?? 20),
    });
    if (params.after) {
      queryParams.set('after', params.after);
    }

    const response = await this.request<PostsResponse>(
      `${params.pageId}/published_posts?${queryParams.toString()}`,
      {
        token: params.pageToken,
        retries: 2,
      },
    );

    const data: CommentPagePostDto[] = (response.data ?? []).map((item) => ({
      id: item.id,
      message: item.message ?? '',
      createdTime: item.created_time,
      fullPicture: item.full_picture ?? null,
      permalinkUrl: item.permalink_url ?? null,
      commentCount: item.comments?.summary?.total_count ?? 0,
    }));

    const after = response.paging?.cursors?.after;
    const nextCursor = response.paging?.next && after ? after : null;
    return { data, nextCursor };
  }

  async listPostComments(params: {
    postId: string;
    pageToken: string;
    after?: string | undefined;
    limit?: number | undefined;
  }): Promise<{ data: FacebookCommentDto[]; nextCursor: string | null }> {
    type CommentNode = {
      id: string;
      message?: string;
      from?: {
        id?: string;
        name?: string;
        picture?: {
          data?: {
            url?: string;
          };
        };
      };
      created_time: string;
      like_count?: number;
      comment_count?: number;
      is_hidden?: boolean;
    };
    type CommentsResponse = {
      data?: CommentNode[];
      paging?: {
        cursors?: { after?: string };
        next?: string;
      };
    };

    const queryParams = new URLSearchParams({
      fields: 'id,message,from{id,name,picture},created_time,like_count,comment_count,is_hidden',
      order: 'reverse_chronological',
      limit: String(params.limit ?? 25),
    });
    if (params.after) {
      queryParams.set('after', params.after);
    }

    const response = await this.request<CommentsResponse>(
      `${params.postId}/comments?${queryParams.toString()}`,
      {
        token: params.pageToken,
        retries: 2,
      },
    );

    const data: FacebookCommentDto[] = (response.data ?? []).map((item) => ({
      id: item.id,
      message: item.message ?? '',
      createdTime: item.created_time,
      likeCount: typeof item.like_count === 'number' ? item.like_count : 0,
      commentCount: typeof item.comment_count === 'number' ? item.comment_count : 0,
      isHidden: Boolean(item.is_hidden),
      author: {
        id: item.from?.id ?? null,
        name: item.from?.name ?? 'Usuario de Facebook',
        pictureUrl: item.from?.picture?.data?.url ?? null,
      },
    }));

    const after = response.paging?.cursors?.after;
    const nextCursor = response.paging?.next && after ? after : null;
    return { data, nextCursor };
  }

  async replyToComment(params: {
    commentId: string;
    pageToken: string;
    message: string;
  }): Promise<{ commentId: string }> {
    const response = await this.request<{ id: string }>(`${params.commentId}/comments`, {
      method: 'POST',
      token: params.pageToken,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ message: params.message }).toString(),
    });
    return { commentId: response.id };
  }

  async setCommentHidden(params: {
    commentId: string;
    pageToken: string;
    isHidden: boolean;
  }): Promise<{ success: boolean }> {
    const response = await this.request<{ success?: boolean }>(`${params.commentId}`, {
      method: 'POST',
      token: params.pageToken,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ is_hidden: String(params.isHidden) }).toString(),
    });
    return { success: response.success ?? true };
  }

  async deleteComment(params: {
    commentId: string;
    pageToken: string;
  }): Promise<{ success: boolean }> {
    const response = await this.request<{ success?: boolean }>(`${params.commentId}`, {
      method: 'DELETE',
      token: params.pageToken,
    });
    return { success: response.success ?? true };
  }
}
